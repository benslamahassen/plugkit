import {
  definePlugin,
  defineTool,
  ToolError,
  type RateLimitPolicy,
  type RuntimeTool,
} from "@plugkit/core";
import { z } from "zod";
import { classifyIssue, type Classification } from "./classify.js";
import { createGitHubClient, type GitHubIssue } from "./github.js";

const classifyInput = z.object({
  title: z.string().trim().min(1).max(300),
  body: z.string().max(20_000).default(""),
});

const classificationOutput = z.object({
  priority: z.enum(["p0", "p1", "p2", "p3"]),
  kind: z.enum(["security", "bug", "feature", "docs", "question", "other"]),
  suggestedLabels: z.array(z.string()),
  needsReproduction: z.boolean(),
  rationale: z.array(z.string()),
});

const repoInput = {
  owner: z.string().trim().min(1).max(100),
  repo: z.string().trim().min(1).max(100),
};

export function createClassifyIssueTool<TEnv>(options?: {
  rateLimit?: RateLimitPolicy;
}): RuntimeTool<TEnv> {
  return defineTool({
    name: "classify_issue",
    description:
      "Classify a GitHub issue title and body with deterministic keyword rules. This does not call a model.",
    input: classifyInput,
    output: classificationOutput,
    annotations: {
      title: "Classify issue",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    rateLimit: options?.rateLimit ?? { limit: 60, windowMs: 60_000 },
    handler: async ({ input }) => classifyIssue(input),
  });
}

export function createTriageGithubIssueTool<TEnv extends { GITHUB_TOKEN?: string }>(options?: {
  rateLimit?: RateLimitPolicy;
  fetchImpl?: typeof fetch;
}): RuntimeTool<TEnv> {
  return defineTool({
    name: "triage_github_issue",
    description:
      "Fetch one public GitHub issue and return a rules-based triage suggestion. Does not modify the issue.",
    input: z.object({ ...repoInput, number: z.number().int().min(1).max(1_000_000_000) }),
    output: z.object({
      issue: z.object({
        number: z.number(),
        title: z.string(),
        url: z.string(),
        labels: z.array(z.string()),
      }),
      classification: classificationOutput,
    }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    rateLimit: options?.rateLimit ?? { limit: 20, windowMs: 60_000 },
    handler: async ({ input, ctx }) => {
      const client = createGitHubClient({
        token: ctx.env.GITHUB_TOKEN,
        fetchImpl: options?.fetchImpl,
      });
      const issue = await client.getIssue(input.owner, input.repo, input.number, ctx.signal);
      if (issue.isPullRequest) throw new ToolError("That number is a pull request, not an issue");
      return {
        issue: {
          number: issue.number,
          title: issue.title,
          url: issue.htmlUrl,
          labels: issue.labels,
        },
        classification: classifyIssue(issue),
      };
    },
  });
}

export function createListOpenIssuesTool<TEnv extends { GITHUB_TOKEN?: string }>(options?: {
  rateLimit?: RateLimitPolicy;
  fetchImpl?: typeof fetch;
}): RuntimeTool<TEnv> {
  return defineTool({
    name: "list_open_issues",
    description: "List open GitHub issues for a repository, excluding pull requests.",
    input: z.object({ ...repoInput, limit: z.number().int().min(1).max(20).default(10) }),
    output: z.object({
      issues: z.array(z.object({ number: z.number(), title: z.string(), url: z.string() })),
    }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    rateLimit: options?.rateLimit ?? { limit: 20, windowMs: 60_000 },
    handler: async ({ input, ctx }) => {
      const client = createGitHubClient({
        token: ctx.env.GITHUB_TOKEN,
        fetchImpl: options?.fetchImpl,
      });
      const issues = await client.listOpenIssues(input.owner, input.repo, input.limit, ctx.signal);
      return {
        issues: issues.map((issue) => ({
          number: issue.number,
          title: issue.title,
          url: issue.htmlUrl,
        })),
      };
    },
  });
}

export function createGithubTriagePlugin(options?: { fetchImpl?: typeof fetch }) {
  return definePlugin<{ GITHUB_TOKEN?: string }>({
    name: "github-triage",
    version: "0.1.0",
    title: "GitHub issue triage",
    description: "Rules-based triage suggestions for GitHub issues.",
    instructions: "Suggestions are keyword rules, not a model. Nothing is posted back to GitHub.",
    tools: [
      createClassifyIssueTool(),
      createTriageGithubIssueTool({ fetchImpl: options?.fetchImpl }),
      createListOpenIssuesTool({ fetchImpl: options?.fetchImpl }),
    ],
  });
}

export type { Classification, GitHubIssue };
