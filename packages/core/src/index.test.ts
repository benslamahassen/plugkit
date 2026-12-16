import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiKeyAuth,
  createJwtVerifier,
  createLogger,
  createMcpHandler,
  definePlugin,
  definePrompt,
  defineResource,
  defineTool,
  cloudflareRateLimiter,
  kvRateLimiter,
  memoryRateLimiter,
  oauthAuth,
  parseApiKeys,
  redact,
  ToolError,
  type KvNamespace,
  type PluginExecutionContext,
} from "./index.js";

const ctx: PluginExecutionContext = { waitUntil() {} };

afterEach(() => {
  vi.restoreAllMocks();
});

function plugin() {
  return definePlugin({
    name: "sample",
    version: "0.1.0",
    title: "Sample",
    instructions: "Use the tools.",
    tools: [
      defineTool({
        name: "echo",
        description: "Echo a message.",
        input: z.object({ message: z.string().min(1).max(20) }),
        output: z.object({ message: z.string() }),
        annotations: { readOnlyHint: true, title: "Echo" },
        rateLimit: { limit: 2, windowMs: 60_000 },
        handler: async ({ input }) => ({ message: input.message }),
      }),
    ],
    resources: [
      defineResource({
        uri: "sample://guide",
        name: "guide",
        description: "Short guide",
        read: async () => ({ text: "hello" }),
      }),
    ],
    prompts: [
      definePrompt({
        name: "summarize",
        description: "Summarize text",
        args: z.object({ text: z.string().min(1).max(100) }),
        render: async ({ input }) => ({
          messages: [{ role: "user", content: { type: "text", text: `Summarize: ${input.text}` } }],
        }),
      }),
    ],
  });
}

async function post(
  handler: ReturnType<typeof createMcpHandler>,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const response = await handler.fetch(
    new Request("https://plugins.example/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    {},
    ctx,
  );
  const text = await response.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { response, text, json };
}

describe("plugin definition", () => {
  it("rejects duplicate tools and non-object inputs", () => {
    const echo = defineTool({
      name: "echo",
      description: "Echo",
      input: z.object({}),
      handler: async () => ({}),
    });
    expect(() => definePlugin({ name: "sample", version: "0.1.0", tools: [echo, echo] })).toThrow(
      /Duplicate tool/,
    );
    expect(() =>
      defineTool({
        name: "bad",
        description: "Bad",
        input: z.string(),
        handler: async () => "x",
      }),
    ).toThrow(/JSON object schema/);
  });

  it("builds a manifest without secrets", () => {
    const manifest = plugin().manifest();
    expect(manifest.transport).toEqual({
      type: "streamable-http",
      endpoint: "/mcp",
      session: "stateless",
    });
    expect(manifest.tools[0]?.inputSchema.type).toBe("object");
    expect(manifest.auth.type).toBe("none");
    expect(JSON.stringify(manifest)).not.toContain("sk-");
  });
});

describe("streamable http", () => {
  it("negotiates initialize and lists tools", async () => {
    const handler = createMcpHandler(plugin(), { exposure: "public" });
    const init = await post(handler, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      },
    });
    expect(init.response.status).toBe(200);
    expect(init.response.headers.get("mcp-protocol-version")).toBe("2025-06-18");
    expect(init.json).toMatchObject({
      result: {
        protocolVersion: "2025-06-18",
        serverInfo: { name: "sample", version: "0.1.0" },
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
      },
    });

    const notice = await handler.fetch(
      new Request("https://plugins.example/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      }),
      {},
      ctx,
    );
    expect(notice.status).toBe(202);
    expect(await notice.text()).toBe("");

    const list = await post(handler, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    const tools = (
      list.json as { result: { tools: { name: string; annotations: { title: string } }[] } }
    ).result.tools;
    expect(tools.map((tool) => tool.name)).toEqual(["echo"]);
    expect(tools[0]?.annotations.title).toBe("Echo");
  });

  it("calls a tool and hides rejected input values", async () => {
    const handler = createMcpHandler(plugin(), { exposure: "public" });
    const ok = await post(handler, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "echo", arguments: { message: "hi" } },
    });
    expect(ok.json).toMatchObject({
      result: { isError: false, structuredContent: { message: "hi" } },
    });

    const secret = "super-secret-value-that-is-too-long";
    const bad = await post(handler, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "echo", arguments: { message: secret } },
    });
    expect(bad.response.status).toBe(200);
    expect(JSON.stringify(bad.json)).not.toContain(secret);
    expect(JSON.stringify(bad.json)).toContain("Invalid input");
  });

  it("rejects batches, bad accept, bad content type, and foreign origins when local", async () => {
    const local = createMcpHandler(plugin());
    const batch = await post(local, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(batch.response.status).toBe(400);
    expect(batch.json).toMatchObject({ error: { code: -32600 } });

    const accept = await post(
      local,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { accept: "text/html" },
    );
    expect(accept.response.status).toBe(406);

    const type = await post(
      local,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { "content-type": "text/plain" },
    );
    expect(type.response.status).toBe(415);

    const origin = await post(
      local,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { origin: "https://evil.example" },
    );
    expect(origin.response.status).toBe(403);

    const get = await local.fetch(new Request("https://plugins.example/mcp"), {}, ctx);
    expect(get.status).toBe(405);
    const del = await local.fetch(
      new Request("https://plugins.example/mcp", { method: "DELETE" }),
      {},
      ctx,
    );
    expect(del.status).toBe(200);
  });

  it("answers with SSE when the client only accepts event-stream", async () => {
    const handler = createMcpHandler(plugin(), { exposure: "public" });
    const result = await post(
      handler,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { accept: "text/event-stream" },
    );
    expect(result.response.headers.get("content-type")).toContain("text/event-stream");
    expect(result.text).toContain("event: message");
    expect(result.text).toContain('"result":{}');
  });

  it("rate limits per tool and ignores X-Forwarded-For", async () => {
    let now = 1_700_000_000_000;
    const handler = createMcpHandler(plugin(), { exposure: "public", clock: () => now });
    const call = (forwarded: string) =>
      post(
        handler,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "echo", arguments: { message: "a" } },
        },
        { "x-forwarded-for": forwarded, "cf-connecting-ip": "203.0.113.8" },
      );
    expect((await call("1.1.1.1")).response.status).toBe(200);
    expect((await call("8.8.8.8")).response.status).toBe(200);
    const limited = await call("9.9.9.9");
    expect(limited.response.status).toBe(429);
    expect(limited.response.headers.get("retry-after")).toBeTruthy();
    expect(limited.json).toMatchObject({ error: { code: -32029 } });

    now += 60_000;
    expect((await call("1.1.1.1")).response.status).toBe(200);
  });

  it("does not treat a spoofed forwarding header as the client", async () => {
    const now = 1_700_000_000_000;
    const handler = createMcpHandler(plugin(), {
      exposure: "public",
      clock: () => now,
      globalRateLimit: { limit: 1, windowMs: 60_000 },
    });
    const call = (ip: string) =>
      post(
        handler,
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { "cf-connecting-ip": ip, "x-forwarded-for": "1.2.3.4" },
      );
    expect((await call("203.0.113.9")).response.status).toBe(200);
    expect((await call("203.0.113.9")).response.status).toBe(429);
    expect((await call("203.0.113.10")).response.status).toBe(200);
  });

  it("returns a generic internal error when a tool throws", async () => {
    const tool = defineTool({
      name: "boom",
      description: "Fails",
      input: z.object({}),
      handler: async () => {
        throw new Error("database password=hunter2");
      },
    });
    const handler = createMcpHandler(
      definePlugin({ name: "sample", version: "0.1.0", tools: [tool] }),
      { exposure: "public" },
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await post(handler, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "boom", arguments: {} },
    });
    expect(result.response.status).toBe(200);
    expect(JSON.stringify(result.json)).toContain("Internal error");
    expect(JSON.stringify(result.json)).not.toContain("hunter2");
    expect(errorSpy.mock.calls.join(" ")).toContain("hunter2");
  });

  it("surfaces ToolError messages and times out hung tools", async () => {
    const tool = defineTool({
      name: "fail",
      description: "Fails cleanly",
      input: z.object({}),
      handler: async () => {
        throw new ToolError("Missing note");
      },
    });
    const hang = defineTool({
      name: "hang",
      description: "Hangs",
      input: z.object({}),
      handler: () => new Promise(() => undefined),
    });
    const handler = createMcpHandler(
      definePlugin({ name: "sample", version: "0.1.0", tools: [tool, hang] }),
      { exposure: "public", toolTimeoutMs: 20 },
    );
    const failed = await post(handler, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "fail", arguments: {} },
    });
    expect(failed.json).toMatchObject({
      result: { isError: true, content: [{ text: "Missing note" }] },
    });
    const timed = await post(handler, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "hang", arguments: {} },
    });
    expect(timed.json).toMatchObject({
      result: { isError: true, content: [{ text: "Tool timed out" }] },
    });
  });

  it("reads resources and renders prompts", async () => {
    const handler = createMcpHandler(plugin(), { exposure: "public" });
    const resource = await post(handler, {
      jsonrpc: "2.0",
      id: 1,
      method: "resources/read",
      params: { uri: "sample://guide" },
    });
    expect(resource.json).toMatchObject({ result: { contents: [{ text: "hello" }] } });
    const missing = await post(handler, {
      jsonrpc: "2.0",
      id: 2,
      method: "resources/read",
      params: { uri: "sample://missing" },
    });
    expect(missing.json).toMatchObject({ error: { code: -32002 } });
    const prompt = await post(handler, {
      jsonrpc: "2.0",
      id: 3,
      method: "prompts/get",
      params: { name: "summarize", arguments: { text: "ship it" } },
    });
    expect(JSON.stringify(prompt.json)).toContain("Summarize: ship it");
  });

  it("rejects an unsupported protocol header and unknown methods", async () => {
    const handler = createMcpHandler(plugin(), { exposure: "public" });
    const version = await post(
      handler,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { "mcp-protocol-version": "1999-01-01" },
    );
    expect(version.response.status).toBe(400);
    const missing = await post(handler, { jsonrpc: "2.0", id: 1, method: "widgets/spin" });
    expect(missing.json).toMatchObject({ error: { code: -32601 } });
  });

  it("paginates tool lists", async () => {
    const tools = Array.from({ length: 51 }, (_, index) =>
      defineTool({
        name: `tool${index}`,
        description: "A tool",
        input: z.object({}),
        handler: async () => ({}),
      }),
    );
    const handler = createMcpHandler(definePlugin({ name: "sample", version: "0.1.0", tools }), {
      exposure: "public",
    });
    const first = await post(handler, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const page = first.json as { result: { tools: unknown[]; nextCursor?: string } };
    expect(page.result.tools).toHaveLength(50);
    expect(page.result.nextCursor).toBeTruthy();
    const second = await post(handler, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: { cursor: page.result.nextCursor },
    });
    const rest = second.json as { result: { tools: unknown[]; nextCursor?: string } };
    expect(rest.result.tools).toHaveLength(1);
    expect(rest.result.nextCursor).toBeUndefined();
  });
});

describe("auth", () => {
  const keys = JSON.stringify([
    { name: "ci", key: "local-test-key-0001", scopes: ["notes.read"] },
    { name: "writer", key: "local-test-key-0002", scopes: ["notes.write"] },
  ]);

  it("parses key configuration and fails closed", () => {
    expect(parseApiKeys(undefined)).toEqual([]);
    expect(parseApiKeys(keys)).toHaveLength(2);
    expect(() => parseApiKeys("{")).toThrow(/JSON/);
    expect(() =>
      parseApiKeys(JSON.stringify([{ name: "a", key: "short", scopes: ["x"] }])),
    ).toThrow(/shape/);
  });

  it("accepts a matching key and does not reveal which check failed", async () => {
    const tool = defineTool({
      name: "read",
      description: "Read",
      input: z.object({}),
      requiredScopes: ["notes.read"],
      handler: async ({ ctx: toolCtx }) => ({ who: toolCtx.principal.id }),
    });
    const handler = createMcpHandler(
      definePlugin({
        name: "sample",
        version: "0.1.0",
        auth: apiKeyAuth({ keys: () => keys }),
        tools: [tool],
      }),
      { exposure: "public" },
    );
    const missing = await post(handler, { jsonrpc: "2.0", id: 1, method: "ping" });
    const wrong = await post(
      handler,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { authorization: "Bearer local-test-key-nope" },
    );
    expect(missing.response.status).toBe(401);
    expect(wrong.response.status).toBe(401);
    expect(missing.json).toEqual(wrong.json);
    expect(JSON.stringify(wrong.json)).not.toContain("local-test-key");

    const ok = await post(
      handler,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: {} } },
      { authorization: "Bearer local-test-key-0001" },
    );
    expect(ok.json).toMatchObject({ result: { structuredContent: { who: "ci" } } });

    const forbidden = await post(
      handler,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read", arguments: {} } },
      { "x-api-key": "local-test-key-0002" },
    );
    expect(forbidden.response.status).toBe(403);
  });

  it("logs invalid key configuration without returning it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const handler = createMcpHandler(
      definePlugin({
        name: "sample",
        version: "0.1.0",
        auth: apiKeyAuth({ keys: () => "not-json" }),
      }),
      { exposure: "public" },
    );
    const result = await post(
      handler,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { authorization: "Bearer local-test-key-0001" },
    );
    expect(result.response.status).toBe(401);
    expect(result.text).not.toContain("not-json");
    expect(warn.mock.calls.join(" ")).toContain("API_KEYS");
  });

  it("publishes oauth protected resource metadata and verifies tokens", async () => {
    const { publicKey, privateKey } = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const jwk = await crypto.subtle.exportKey("jwk", publicKey);
    const verifier = createJwtVerifier({
      jwksUrl: "https://issuer.example/keys",
      issuer: "https://issuer.example",
      audience: "https://plugins.example/mcp",
      fetchImpl: async () => Response.json({ keys: [{ ...jwk, kid: "one", alg: "RS256" }] }),
      now: () => 1_700_000_000_000,
    });
    const token = await signJwt(privateKey, {
      iss: "https://issuer.example",
      aud: "https://plugins.example/mcp",
      sub: "user-1",
      exp: 1_700_000_000 + 600,
      scope: "notes.read",
    });
    const flipped = `${token.slice(0, -2)}${token.endsWith("a") ? "b" : "a"}`;
    const auth = oauthAuth({
      authorizationServers: ["https://issuer.example"],
      scopesSupported: ["notes.read"],
      verify: async (presented) => verifier(presented),
    });
    const handler = createMcpHandler(
      definePlugin({
        name: "sample",
        version: "0.1.0",
        auth,
        tools: [
          defineTool({
            name: "who",
            description: "Who",
            input: z.object({}),
            handler: async ({ ctx: toolCtx }) => ({
              id: toolCtx.principal.id,
              scopes: toolCtx.principal.scopes,
            }),
          }),
        ],
      }),
      { exposure: "public" },
    );
    const metadata = await handler.fetch(
      new Request("https://plugins.example/.well-known/oauth-protected-resource/mcp"),
      {},
      ctx,
    );
    expect(await metadata.json()).toMatchObject({
      resource: "https://plugins.example/mcp",
      authorization_servers: ["https://issuer.example"],
    });
    const denied = await post(
      handler,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { authorization: `Bearer ${flipped}` },
    );
    expect(denied.response.status).toBe(401);
    expect(denied.response.headers.get("www-authenticate")).toContain("resource_metadata=");
    const allowed = await post(
      handler,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "who", arguments: {} } },
      { authorization: `Bearer ${token}` },
    );
    expect(allowed.json).toMatchObject({
      result: { structuredContent: { id: "user-1", scopes: ["notes.read"] } },
    });
    expect(await verifier("not-a-jwt")).toBeNull();
    expect(await verifier(`${token.split(".").slice(0, 2).join(".")}.sig`)).toBeNull();
  });
});

describe("limiters and logs", () => {
  it("redacts secrets and enforces memory, kv, and binding limits", async () => {
    expect(redact({ authorization: "Bearer secret", nested: { token: "abc", ok: 1 } })).toEqual({
      authorization: "[redacted]",
      nested: { token: "[redacted]", ok: 1 },
    });
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => {
      lines.push(String(line));
    });
    createLogger({ authorization: "nope" }).info("ready", { password: "hunter2" });
    expect(lines.join(" ")).not.toContain("hunter2");
    expect(lines.join(" ")).toContain("[redacted]");

    const memory = memoryRateLimiter();
    const policy = { limit: 1, windowMs: 60_000 };
    expect((await memory.consume("a", policy, 10_000)).allowed).toBe(true);
    expect((await memory.consume("a", policy, 10_000)).allowed).toBe(false);
    expect((await memory.consume("a", policy, 80_000)).allowed).toBe(true);

    const kv = memoryKv();
    const stored = kvRateLimiter(kv);
    expect((await stored.consume("b", policy, 10_000)).allowed).toBe(true);
    expect((await stored.consume("b", policy, 10_000)).allowed).toBe(false);

    let calls = 0;
    const edge = cloudflareRateLimiter({
      async limit() {
        calls += 1;
        return { success: calls < 2 };
      },
    });
    expect((await edge.consume("c", policy, 10_000)).remaining).toBeNull();
    expect((await edge.consume("c", policy, 10_000)).allowed).toBe(false);
  });
});

function memoryKv(): KvNamespace {
  const values = new Map<string, { value: string; expiresAt?: number }>();
  return {
    async get(key) {
      const entry = values.get(key);
      if (!entry) return null;
      if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
        values.delete(key);
        return null;
      }
      return entry.value;
    },
    async put(key, value, options) {
      values.set(key, {
        value,
        ...(options?.expirationTtl ? { expiresAt: Date.now() + options.expirationTtl * 1000 } : {}),
      });
    },
    async delete(key) {
      values.delete(key);
    },
    async list() {
      return { keys: [...values.keys()].map((name) => ({ name })), list_complete: true };
    },
  };
}

async function signJwt(privateKey: CryptoKey, claims: Record<string, unknown>): Promise<string> {
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "one" }));
  const payload = base64Url(JSON.stringify(claims));
  const signature = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    privateKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${base64UrlBytes(new Uint8Array(signature))}`;
}

function base64Url(value: string): string {
  return base64UrlBytes(new TextEncoder().encode(value));
}

function base64UrlBytes(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
