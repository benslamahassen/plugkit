import { describe, expect, it } from "vitest";
import { assertMcpContract, createToolTester } from "@plugkit/testing";
import { classifyIssue } from "./classify.js";
import { createGithubTriagePlugin, createTriageGithubIssueTool } from "./index.js";
import { createGitHubClient } from "./github.js";
import { definePlugin } from "@plugkit/core";

describe("classifyIssue", () => {
  it("ranks security above bugs and asks for reproduction when missing", () => {
    const result = classifyIssue({
      title: "XSS in the issue title renderer",
      body: "A vulnerability lets a script tag through.",
    });
    expect(result.priority).toBe("p0");
    expect(result.kind).toBe("security");
    expect(result.needsReproduction).toBe(true);
    expect(result.suggestedLabels).toEqual(["security", "needs-repro"]);
  });

  it("accepts a bug that already has steps", () => {
    const result = classifyIssue({
      title: "Crash on startup",
      body: "Steps to reproduce:\n```\nopen the app\n```\nExpected a window. Actual a crash.",
    });
    expect(result).toMatchObject({ priority: "p2", kind: "bug", needsReproduction: false });
    expect(result.suggestedLabels).toEqual(["bug"]);
  });

  it("classifies a cutover documentation title as a bug", () => {
    const result = classifyIssue({
      title: "Documentation for crash recovery during a rolling cutover",
    });
    expect(result.kind).toBe("bug");
    expect(result.priority).toBe("p2");
  });

  it("keeps docs, features, and questions at p3", () => {
    expect(classifyIssue({ title: "Typo in the README", body: "documentation nit" }).kind).toBe(
      "docs",
    );
    expect(classifyIssue({ title: "Feature request: dark mode", body: "proposal" }).kind).toBe(
      "feature",
    );
    expect(classifyIssue({ title: "How do I deploy this?", body: "" }).kind).toBe("question");
    expect(classifyIssue({ title: "Hello", body: "just saying hi" })).toMatchObject({
      kind: "other",
      priority: "p3",
      needsReproduction: false,
    });
  });
});

describe("github client", () => {
  it("rejects unsafe names and does not send the token off api.github.com", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push(url);
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBeNull();
      return Response.json([]);
    };
    const client = createGitHubClient({
      token: "github-token-value",
      baseUrl: "https://example.com",
      fetchImpl,
    });
    await expect(
      client.listOpenIssues("../etc", "passwd", 5, AbortSignal.timeout(1000)),
    ).rejects.toThrow(/Invalid GitHub/);
    await client.listOpenIssues("example-org", "plugkit", 5, AbortSignal.timeout(1000));
    expect(calls[0]).toContain("https://example.com/repos/example-org/plugkit/issues");
  });

  it("drops pull requests and maps rate limits without returning the body", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/issues/4")) {
        return new Response("nope", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
      }
      return Response.json([
        {
          number: 1,
          title: "Bug",
          body: "crash",
          state: "open",
          html_url: "https://github.com/acme/app/issues/1",
          labels: [{ name: "bug" }],
        },
        {
          number: 2,
          title: "PR",
          body: "",
          state: "open",
          html_url: "https://github.com/acme/app/pull/2",
          labels: [],
          pull_request: { url: "https://api.github.com/pulls/2" },
        },
      ]);
    };
    const client = createGitHubClient({ fetchImpl });
    const issues = await client.listOpenIssues("acme", "app", 10, AbortSignal.timeout(1000));
    expect(issues.map((issue) => issue.number)).toEqual([1]);
    await expect(client.getIssue("acme", "app", 4, AbortSignal.timeout(1000))).rejects.toThrow(
      /rate limit/,
    );
  });
});

describe("github triage plugin", () => {
  it("triages a fetched issue and satisfies the MCP contract", async () => {
    const fetchImpl: typeof fetch = async () =>
      Response.json({
        number: 9,
        title: "Production down for all users",
        body: "outage since 09:00",
        state: "open",
        html_url: "https://github.com/acme/app/issues/9",
        labels: [],
      });
    const plugin = definePlugin<{ GITHUB_TOKEN?: string }>({
      name: "github-triage",
      version: "0.1.0",
      tools: [createTriageGithubIssueTool({ fetchImpl })],
    });
    const tester = createToolTester(plugin, { env: {} });
    const result = await tester.call("triage_github_issue", {
      owner: "acme",
      repo: "app",
      number: 9,
    });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      classification: { priority: "p1", kind: "bug" },
    });
    await assertMcpContract(createGithubTriagePlugin({ fetchImpl }), {
      expectedTools: ["classify_issue", "triage_github_issue", "list_open_issues"],
    });
  });
});
