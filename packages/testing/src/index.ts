import assert from "node:assert/strict";
import {
  createLogger,
  createMcpHandler,
  type KvNamespace,
  type Plugin,
  type PluginExecutionContext,
  type Principal,
  type ToolCallResult,
  type ToolContext,
} from "@plugkit/core";

const execution: PluginExecutionContext = { waitUntil() {} };

export function memoryKv(): KvNamespace {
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
        ...(options?.expirationTtl !== undefined
          ? { expiresAt: Date.now() + options.expirationTtl * 1000 }
          : {}),
      });
    },
    async delete(key) {
      values.delete(key);
    },
    async list(options) {
      const prefix = options?.prefix ?? "";
      const keys = [...values.keys()].filter((key) => key.startsWith(prefix)).sort();
      const start = options?.cursor ? Number(options.cursor) : 0;
      const limit = options?.limit ?? 100;
      const slice = keys.slice(start, start + limit);
      const next = start + slice.length;
      return {
        keys: slice.map((name) => ({ name })),
        list_complete: next >= keys.length,
        ...(next < keys.length ? { cursor: String(next) } : {}),
      };
    },
  };
}

export interface ToolTester {
  call(
    name: string,
    input: unknown,
    overrides?: { principal?: Principal; now?: number },
  ): Promise<ToolCallResult>;
  request(
    body: unknown,
    init?: { headers?: Record<string, string>; method?: string },
  ): Promise<{ status: number; headers: Headers; text: string; json: unknown }>;
}

export function createToolTester<TEnv>(
  plugin: Plugin<TEnv>,
  options?: {
    env?: TEnv;
    principal?: Principal;
    clock?: () => number;
    exposure?: "public" | "local";
  },
): ToolTester {
  const env = options?.env ?? ({} as TEnv);
  const clock = options?.clock ?? Date.now;
  const handler = createMcpHandler(plugin, {
    exposure: options?.exposure ?? "public",
    clock,
    logger: createLogger({ service: plugin.name }, "error"),
  });
  return {
    async call(name, input, overrides) {
      const ctx: ToolContext<TEnv> = {
        env,
        principal: overrides?.principal ?? {
          id: "test",
          type: "anonymous",
          scopes: ["*"],
        },
        requestId: "test",
        signal: AbortSignal.timeout(5_000),
        log: createLogger({ service: plugin.name }, "error"),
        now: () => overrides?.now ?? clock(),
      };
      return plugin.callTool(name, input, ctx);
    },
    async request(body, init) {
      const response = await handler.fetch(
        new Request("https://plugins.example/mcp", {
          method: init?.method ?? "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...init?.headers,
          },
          body:
            init?.method === "GET" || init?.method === "DELETE" ? undefined : JSON.stringify(body),
        }),
        env,
        execution,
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
      return { status: response.status, headers: response.headers, text, json };
    },
  };
}

export async function assertMcpContract<TEnv>(
  plugin: Plugin<TEnv>,
  options?: {
    env?: TEnv;
    headers?: Record<string, string>;
    expectedTools?: readonly string[];
  },
): Promise<void> {
  const tester = createToolTester(plugin, { env: options?.env, exposure: "local" });
  const headers = options?.headers ?? {};
  const init = await tester.request(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "plugkit-contract", version: "0.1.0" },
      },
    },
    { headers },
  );
  assert.equal(init.status, 200);
  assert.equal(
    (init.json as { result?: { protocolVersion?: string } }).result?.protocolVersion,
    "2025-06-18",
  );

  const ready = await tester.request(
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { headers },
  );
  assert.equal(ready.status, 202);

  const listed = await tester.request({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { headers });
  assert.equal(listed.status, 200);
  const names = (
    (listed.json as { result?: { tools?: { name: string }[] } }).result?.tools ?? []
  ).map((tool) => tool.name);
  if (options?.expectedTools) assert.deepEqual(names, [...options.expectedTools]);

  const ping = await tester.request({ jsonrpc: "2.0", id: 3, method: "ping" }, { headers });
  assert.equal(ping.status, 200);

  const unknown = await tester.request(
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope", arguments: {} } },
    { headers },
  );
  assert.equal((unknown.json as { error?: { code?: number } }).error?.code, -32602);

  const badArgs = await tester.request(
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: names[0] ?? "nope", arguments: [] },
    },
    { headers },
  );
  assert.equal((badArgs.json as { error?: { code?: number } }).error?.code, -32602);

  const batch = await tester.request([{ jsonrpc: "2.0", id: 6, method: "ping" }], { headers });
  assert.equal(batch.status, 400);

  const origin = await tester.request(
    { jsonrpc: "2.0", id: 7, method: "ping" },
    { headers: { ...headers, origin: "https://evil.example" } },
  );
  assert.equal(origin.status, 403);

  const resources = await tester.request(
    { jsonrpc: "2.0", id: 8, method: "resources/list" },
    { headers },
  );
  assert.ok(
    Array.isArray((resources.json as { result?: { resources?: unknown } }).result?.resources),
  );
  const prompts = await tester.request(
    { jsonrpc: "2.0", id: 9, method: "prompts/list" },
    { headers },
  );
  assert.ok(Array.isArray((prompts.json as { result?: { prompts?: unknown } }).result?.prompts));
}
