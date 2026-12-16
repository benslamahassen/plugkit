import {
  applySecurityHeaders,
  clientAddress,
  createLogger,
  createMcpHandler,
  definePlugin,
  definePrompt,
  defineResource,
  memoryRateLimiter,
  type PluginExecutionContext,
} from "@plugkit/core";
import { createClassifyIssueTool } from "@plugkit/example-github-triage";
import { createFetchMarkdownTool, createOutlineMarkdownTool } from "@plugkit/example-url-markdown";
import { z } from "zod";
import { PLAYGROUND_SCRIPT, renderHome, renderMessage } from "./page.js";

export interface DemoEnv {
  GLOBAL_RATE_LIMIT?: {
    limit(options: { key: string }): Promise<{ success: boolean }>;
  };
}

const log = createLogger({ service: "plugkit" });

const localGate = memoryRateLimiter();

export const demoPlugin = definePlugin<DemoEnv>({
  name: "plugkit",
  version: "0.1.0",
  title: "plugkit demo",
  description: "Read-only MCP tools hosted with plugkit.",
  instructions:
    "classify_issue is a keyword heuristic, not a model. fetch_markdown only retrieves public http(s) documents on ports 80 and 443. outline_markdown reads the text you send. Nothing here writes to GitHub or to storage.",
  tools: [
    createClassifyIssueTool<DemoEnv>({ rateLimit: { limit: 30, windowMs: 60_000 } }),
    createOutlineMarkdownTool<DemoEnv>({ rateLimit: { limit: 30, windowMs: 60_000 } }),
    createFetchMarkdownTool<DemoEnv>({
      rateLimit: { limit: 10, windowMs: 60_000 },
      maxBytes: 100_000,
    }),
  ],
  resources: [
    defineResource({
      uri: "plugkit://guide",
      name: "guide",
      description: "What this public server will and will not do",
      mimeType: "text/markdown",
      read: async () => ({
        text: "Public, read-only tools. No API keys. fetch_markdown refuses private addresses, credentials, and ports other than 80 and 443.",
      }),
    }),
  ],
  prompts: [
    definePrompt({
      name: "triage",
      description: "Ask the client to classify an issue with classify_issue.",
      args: z.object({
        title: z.string().min(1).max(300),
        body: z.string().max(4_000).default(""),
      }),
      render: async ({ input }) => ({
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Use classify_issue on this report.\n\nTitle: ${input.title}\n\n${input.body}`,
            },
          },
        ],
      }),
    }),
  ],
});

const mcp = createMcpHandler(demoPlugin, {
  exposure: "public",
  globalRateLimit: { limit: 60, windowMs: 60_000 },
  logger: log,
});

const executionFallback: PluginExecutionContext = { waitUntil() {} };

export async function handleRequest(
  request: Request,
  env: DemoEnv,
  ctx: PluginExecutionContext = executionFallback,
): Promise<Response> {
  const url = new URL(request.url);
  if (!(await allow(request, env))) {
    log.warn("demo.rate_limit", { path: url.pathname });
    return finish(limited(url.pathname));
  }
  if (
    url.pathname === "/mcp" ||
    url.pathname === "/mcp/" ||
    url.pathname.startsWith("/.well-known/")
  ) {
    return mcp.fetch(request, env, ctx);
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return finish(
      new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } }),
    );
  }
  if (url.pathname === "/") return finish(html(renderHome()));
  if (url.pathname === "/playground.js") {
    return finish(
      new Response(PLAYGROUND_SCRIPT, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "content-security-policy": "default-src 'none'; script-src 'none'",
        },
      }),
    );
  }
  if (url.pathname === "/manifest") {
    return finish(Response.json(demoPlugin.manifest({ endpoint: "/mcp" })));
  }
  if (url.pathname === "/health") {
    return finish(Response.json({ ok: true, service: "plugkit" }));
  }
  return finish(html(renderMessage("Not found", "That path is not part of this demo."), 404));
}

async function allow(request: Request, env: DemoEnv): Promise<boolean> {
  const decision = await localGate.consume(
    `demo:${clientAddress(request)}`,
    { limit: 120, windowMs: 60_000 },
    Date.now(),
  );
  if (!decision.allowed) return false;
  if (!env.GLOBAL_RATE_LIMIT) return true;
  try {
    const result = await env.GLOBAL_RATE_LIMIT.limit({ key: clientAddress(request).slice(0, 64) });
    return result.success;
  } catch (error) {
    log.error("demo.rate_limit_failed", { err: error instanceof Error ? error.name : "Error" });
    return false;
  }
}

function limited(pathname: string): Response {
  const headers = { "retry-after": "60", "cache-control": "no-store" };
  if (pathname === "/mcp" || pathname === "/mcp/") {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32029, message: "Rate limit exceeded" } },
      { status: 429, headers },
    );
  }
  if (pathname.startsWith("/.well-known/") || pathname === "/manifest") {
    return Response.json({ error: "Rate limit exceeded" }, { status: 429, headers });
  }
  return html(
    renderMessage("Slow down", "This demo allows a limited number of requests per minute."),
    429,
    headers,
  );
}

function html(body: string, status = 200, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set(
    "content-security-policy",
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  return new Response(body, { status, headers });
}

function finish(response: Response): Response {
  const headers = new Headers(response.headers);
  applySecurityHeaders(headers);
  return new Response(response.body, { status: response.status, headers });
}
