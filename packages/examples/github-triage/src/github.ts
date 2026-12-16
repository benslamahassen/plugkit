import { z } from "zod";
import { ToolError } from "@plugkit/core";

const OWNER = /^[A-Za-z0-9_.-]{1,100}$/;

const issueSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string().nullable().optional(),
  state: z.string(),
  html_url: z.string(),
  labels: z.array(z.object({ name: z.string() })).optional(),
  pull_request: z.unknown().optional(),
});

const listSchema = z.array(issueSchema);

export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  state: string;
  htmlUrl: string;
  labels: string[];
  isPullRequest: boolean;
}

export interface GitHubClient {
  getIssue(owner: string, repo: string, number: number, signal: AbortSignal): Promise<GitHubIssue>;
  listOpenIssues(
    owner: string,
    repo: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<GitHubIssue[]>;
}

export function createGitHubClient(options?: {
  token?: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}): GitHubClient {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const baseUrl = options?.baseUrl ?? "https://api.github.com";
  return {
    async getIssue(owner, repo, number, signal) {
      const payload = await request(
        fetchImpl,
        issueUrl(baseUrl, owner, repo, `/issues/${number}`),
        options?.token,
        signal,
      );
      const parsed = issueSchema.safeParse(payload);
      if (!parsed.success) throw new ToolError("GitHub returned an unexpected issue payload");
      return toIssue(parsed.data);
    },
    async listOpenIssues(owner, repo, limit, signal) {
      const url = issueUrl(baseUrl, owner, repo, "/issues");
      url.searchParams.set("state", "open");
      url.searchParams.set("per_page", String(limit));
      const payload = await request(fetchImpl, url, options?.token, signal);
      const parsed = listSchema.safeParse(payload);
      if (!parsed.success) throw new ToolError("GitHub returned an unexpected issue list");
      return parsed.data.filter((issue) => issue.pull_request === undefined).map(toIssue);
    },
  };
}

function issueUrl(baseUrl: string, owner: string, repo: string, suffix: string): URL {
  if (!OWNER.test(owner) || !OWNER.test(repo)) throw new ToolError("Invalid GitHub owner or repo");
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ToolError("Invalid GitHub API base URL");
  }
  if (url.protocol !== "https:") throw new ToolError("GitHub API base URL must be https");
  url.pathname = `/repos/${owner}/${repo}${suffix}`;
  url.search = "";
  url.username = "";
  url.password = "";
  return url;
}

async function request(
  fetchImpl: typeof fetch,
  url: URL,
  token: string | undefined,
  signal: AbortSignal,
): Promise<unknown> {
  const headers = new Headers({
    accept: "application/vnd.github+json",
    "user-agent": "plugkit-github-triage/0.1",
    "x-github-api-version": "2022-11-28",
  });
  if (token && url.hostname === "api.github.com") headers.set("authorization", `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetchImpl(url, { headers, signal, redirect: "error" });
  } catch {
    throw new ToolError("GitHub request failed");
  }
  if (response.status === 404) {
    await response.body?.cancel();
    throw new ToolError("GitHub repository or issue was not found");
  }
  if (response.status === 401 || response.status === 403) {
    const remaining = response.headers.get("x-ratelimit-remaining");
    await response.body?.cancel();
    throw new ToolError(
      remaining === "0" ? "GitHub rate limit exceeded" : "GitHub request was not authorized",
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new ToolError(`GitHub request failed with status ${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    throw new ToolError("GitHub returned invalid JSON");
  }
}

function toIssue(issue: z.infer<typeof issueSchema>): GitHubIssue {
  return {
    number: issue.number,
    title: issue.title.slice(0, 300),
    body: (issue.body ?? "").slice(0, 20_000),
    state: issue.state,
    htmlUrl: issue.html_url,
    labels: (issue.labels ?? []).map((label) => label.name).slice(0, 20),
    isPullRequest: issue.pull_request !== undefined,
  };
}
