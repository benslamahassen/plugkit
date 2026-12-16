import { describe, expect, it } from "vitest";
import { handleRequest, type DemoEnv } from "./app.js";
import { PLAYGROUND_SCRIPT, renderHome } from "./page.js";

const ctx = { waitUntil() {} };

async function send(path: string, init?: RequestInit, env: DemoEnv = {}) {
  return handleRequest(new Request(`https://plugkit.codebyben.dev${path}`, init), env, ctx);
}

describe("demo worker", () => {
  it("serves the landing page with the brand, footer, and a safe script", async () => {
    const response = await send("/");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("#7C5CFF");
    expect(html).toContain("https://codebyben.dev");
    expect(html).toContain("https://github.com/benslamahassen/plugkit");
    expect(html).toContain("https://plugkit.codebyben.dev/mcp");
    expect(response.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const script = await send("/playground.js");
    const source = await script.text();
    expect(source).toBe(PLAYGROUND_SCRIPT);
    expect(source).not.toContain("innerHTML");
    expect(source).not.toContain("eval(");
    expect(source).not.toContain("document.write");
    expect(source).toContain("if (id !== null && id !== undefined) message.id = id");
    expect(renderHome()).toContain('src="/playground.js"');
    expect(renderHome()).toContain("min-height: 44px");
  });

  it("speaks MCP and refuses a private fetch", async () => {
    const init = await send("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "demo-test", version: "0" },
        },
      }),
    });
    expect(init.status).toBe(200);
    const list = await send("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    const names = (
      (await list.json()) as { result: { tools: { name: string }[] } }
    ).result.tools.map((tool) => tool.name);
    expect(names).toEqual(["classify_issue", "outline_markdown", "fetch_markdown"]);

    const blocked = await send("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "fetch_markdown",
          arguments: { url: "http://169.254.169.254/latest/meta-data" },
        },
      }),
    });
    const body = (await blocked.json()) as {
      result: { isError: boolean; content: { text: string }[] };
    };
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]?.text).toBe("URL is not allowed");
    expect(JSON.stringify(body)).not.toContain("meta-data");
  });

  it("classifies without calling a network and publishes a manifest", async () => {
    const response = await send("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "classify_issue",
          arguments: { title: "CVE-2026-0001 in the session cookie", body: "vulnerability" },
        },
      }),
    });
    const payload = (await response.json()) as {
      result: { structuredContent: { priority: string } };
    };
    expect(payload.result.structuredContent.priority).toBe("p0");
    const manifest = await send("/manifest");
    expect(manifest.status).toBe(200);
    expect(await manifest.json()).toMatchObject({
      name: "plugkit",
      transport: { endpoint: "/mcp", session: "stateless" },
    });
    expect((await send("/health")).status).toBe(200);
    expect((await send("/missing")).status).toBe(404);
  });

  it("uses the edge rate limit binding and ignores a spoofed forwarding header", async () => {
    const keys: string[] = [];
    const env: DemoEnv = {
      GLOBAL_RATE_LIMIT: {
        limit: async ({ key }) => {
          keys.push(key);
          return { success: false };
        },
      },
    };
    const response = await send(
      "/",
      { headers: { "cf-connecting-ip": "203.0.113.50", "x-forwarded-for": "1.2.3.4" } },
      env,
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(keys).toEqual(["203.0.113.50"]);
    const mcp = await send(
      "/mcp",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "cf-connecting-ip": "203.0.113.60",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      },
      env,
    );
    expect(mcp.status).toBe(429);
    expect(mcp.headers.get("retry-after")).toBe("60");
    expect(await mcp.json()).toMatchObject({ error: { code: -32029 } });
    const manifest = await send(
      "/manifest",
      { headers: { "cf-connecting-ip": "203.0.113.61" } },
      env,
    );
    expect(manifest.status).toBe(429);
    expect(await manifest.json()).toEqual({ error: "Rate limit exceeded" });
  });

  it("fails closed when the rate limit binding throws and does not leak the error", async () => {
    const env: DemoEnv = {
      GLOBAL_RATE_LIMIT: {
        limit: async () => {
          throw new Error("binding token leaked-secret");
        },
      },
    };
    const response = await send("/", { headers: { "cf-connecting-ip": "203.0.113.51" } }, env);
    expect(response.status).toBe(429);
    expect(await response.text()).not.toContain("leaked-secret");
  });
});
