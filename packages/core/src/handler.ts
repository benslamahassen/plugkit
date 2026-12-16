import type { Authenticator } from "./auth-types.js";
import { hasScopes } from "./auth.js";
import type { Plugin } from "./define.js";
import { HttpError, ToolError } from "./errors.js";
import {
  accepts,
  applySecurityHeaders,
  clientAddress,
  normalizeEndpoint,
  readJsonBody,
} from "./http.js";
import { createLogger, type Logger } from "./logging.js";
import { assertRateLimitPolicy, memoryRateLimiter, type RateLimiter } from "./ratelimit.js";
import type {
  PluginExecutionContext,
  Principal,
  ProtocolVersion,
  RateLimitDecision,
  RateLimitPolicy,
  ToolContext,
} from "./types.js";
import { PREFERRED_PROTOCOL_VERSION, RPC, SUPPORTED_PROTOCOL_VERSIONS } from "./types.js";

const DEFAULT_LOCAL_ORIGINS = [
  "http://localhost:8787",
  "http://127.0.0.1:8787",
  "http://localhost:3210",
  "http://127.0.0.1:3210",
];

const LOG_LEVELS = new Set([
  "debug",
  "info",
  "notice",
  "warning",
  "error",
  "critical",
  "alert",
  "emergency",
]);

const PAGE_SIZE = 50;

export interface McpHandlerOptions<TEnv> {
  endpoint?: string;
  /** Local servers reject foreign Origin headers. Public servers do not. */
  exposure?: "public" | "local";
  allowedOrigins?: readonly string[];
  maxBodyBytes?: number;
  toolTimeoutMs?: number;
  rateLimiter?: RateLimiter;
  defaultRateLimit?: RateLimitPolicy;
  globalRateLimit?: RateLimitPolicy;
  auth?: Authenticator<TEnv>;
  clock?: () => number;
  logger?: Logger;
}

export interface PluginWorker<TEnv> {
  fetch(request: Request, env: TEnv, ctx: PluginExecutionContext): Promise<Response>;
}

export function createMcpHandler<TEnv>(
  plugin: Plugin<TEnv>,
  options: McpHandlerOptions<TEnv> = {},
): PluginWorker<TEnv> {
  const endpoint = normalizeEndpoint(options.endpoint ?? "/mcp");
  const exposure = options.exposure ?? "local";
  const allowedOrigins = options.allowedOrigins ?? DEFAULT_LOCAL_ORIGINS;
  const maxBodyBytes = clamp(options.maxBodyBytes ?? 1_048_576, 1_024, 5_000_000);
  const toolTimeoutMs = clamp(options.toolTimeoutMs ?? 10_000, 100, 60_000);
  const limiter = options.rateLimiter ?? memoryRateLimiter();
  const defaultRateLimit = options.defaultRateLimit ?? { limit: 60, windowMs: 60_000 };
  const globalRateLimit = options.globalRateLimit;
  assertRateLimitPolicy(defaultRateLimit, "default rate limit");
  if (globalRateLimit) assertRateLimitPolicy(globalRateLimit, "global rate limit");
  const auth = options.auth ?? plugin.auth;
  const clock = options.clock ?? Date.now;
  const baseLogger = options.logger ?? createLogger({ service: plugin.name });
  const metadataPaths = new Set([
    "/.well-known/oauth-protected-resource",
    `/.well-known/oauth-protected-resource${endpoint}`,
  ]);

  return {
    async fetch(request, env, _ctx) {
      const url = new URL(request.url);
      const pathname = trimTrailingSlash(url.pathname);
      const requestId = crypto.randomUUID();
      const started = clock();
      const log = baseLogger.child({ requestId });
      let protocol: ProtocolVersion = "2025-03-26";

      const finish = (response: Response, fields?: Record<string, unknown>) => {
        log.info("mcp.response", {
          status: response.status,
          durationMs: Math.max(0, clock() - started),
          path: pathname,
          ...fields,
        });
        const headers = new Headers(response.headers);
        headers.set("x-request-id", requestId);
        if (pathname === endpoint || metadataPaths.has(pathname)) {
          headers.set("mcp-protocol-version", protocol);
        }
        applySecurityHeaders(headers);
        applyCors(headers, request, exposure, allowedOrigins);
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      };

      try {
        if (metadataPaths.has(pathname)) {
          if (request.method === "OPTIONS") return finish(new Response(null, { status: 204 }));
          if (originRejected(request, exposure, allowedOrigins)) {
            return finish(Response.json({ error: "Forbidden origin" }, { status: 403 }));
          }
          if (request.method !== "GET") {
            return finish(new Response(null, { status: 405, headers: { allow: "GET, OPTIONS" } }));
          }
          return finish(metadataResponse(auth, request, env, endpoint));
        }

        if (pathname !== endpoint) {
          return finish(Response.json({ error: "Not found" }, { status: 404 }));
        }

        if (request.method === "OPTIONS") return finish(new Response(null, { status: 204 }));

        if (originRejected(request, exposure, allowedOrigins)) {
          return finish(Response.json({ error: "Forbidden origin" }, { status: 403 }), {
            reason: "origin",
          });
        }

        if (request.method === "GET") {
          return finish(
            new Response("Method not allowed", {
              status: 405,
              headers: { allow: "POST, DELETE, OPTIONS" },
            }),
          );
        }
        if (request.method === "DELETE") {
          return finish(new Response(null, { status: 200 }));
        }
        if (request.method !== "POST") {
          return finish(
            new Response(null, { status: 405, headers: { allow: "POST, DELETE, OPTIONS" } }),
          );
        }

        const accept = request.headers.get("accept");
        const jsonOk = accepts(accept, "application/json");
        const sseOk = accepts(accept, "text/event-stream");
        if (!jsonOk && !sseOk) {
          return finish(new Response("Not acceptable", { status: 406 }));
        }
        const asSse = sseOk && !jsonOk;

        const headerVersion = request.headers.get("mcp-protocol-version");
        if (headerVersion !== null && !isProtocolVersion(headerVersion)) {
          return finish(Response.json({ error: "Unsupported protocol version" }, { status: 400 }));
        }
        if (headerVersion && isProtocolVersion(headerVersion)) protocol = headerVersion;

        const body = await readJsonBody(request, maxBodyBytes);
        if (Array.isArray(body)) {
          return finish(
            rpcError(null, RPC.invalidRequest, "JSON-RPC batches are not supported", 400),
            { reason: "batch" },
          );
        }
        const message = parseMessage(body);
        if ("error" in message) {
          return finish(
            rpcError(message.id, message.error.code, message.error.message, message.error.status),
          );
        }
        if (message.kind !== "request") {
          log.info("mcp.notification", { method: message.method });
          return finish(new Response(null, { status: 202 }));
        }

        const authResult = await auth.authenticate(request, env);
        if (!authResult.ok) {
          log.warn("mcp.auth", { status: authResult.status, detail: authResult.logMessage });
          const headers = new Headers();
          if (authResult.wwwAuthenticate) {
            const challenge =
              auth.type === "oauth"
                ? `${authResult.wwwAuthenticate}, resource_metadata="${metadataUrl(request, endpoint)}"`
                : authResult.wwwAuthenticate;
            headers.set("www-authenticate", challenge);
          }
          return finish(
            rpcError(message.id, RPC.unauthorized, authResult.message, authResult.status, headers),
            { reason: "auth" },
          );
        }

        const identity = rateIdentity(authResult.principal, request);
        if (globalRateLimit) {
          const globalDecision = await limiter.consume(
            `global:${identity}`,
            globalRateLimit,
            clock(),
          );
          if (!globalDecision.allowed) {
            log.warn("mcp.rate_limit", { scope: "global" });
            const limited = rateLimited(globalDecision, protocol, clock());
            return finish(jsonRpcResponse(message.id, limited, false), { reason: "rate_limit" });
          }
        }

        const dispatched = await dispatch({
          plugin,
          message,
          env,
          principal: authResult.principal,
          request,
          requestId,
          log,
          clock,
          limiter,
          identity,
          defaultRateLimit,
          toolTimeoutMs,
          protocol,
        });
        protocol = dispatched.protocol;
        return finish(jsonRpcResponse(message.id, dispatched, asSse && dispatched.status === 200), {
          method: message.method,
          tool: dispatched.tool,
        });
      } catch (error) {
        if (error instanceof HttpError) {
          const id = null;
          if (error.rpcCode !== undefined) {
            const headers = new Headers(error.headers);
            return finish(rpcError(id, error.rpcCode, error.message, error.status, headers));
          }
          return finish(
            Response.json(
              { error: error.message },
              { status: error.status, headers: error.headers },
            ),
          );
        }
        log.error("mcp.unhandled", {
          err:
            error instanceof Error
              ? { name: error.name, message: error.message }
              : { name: "Error" },
        });
        return finish(rpcError(null, RPC.internal, "Internal error", 500));
      }
    },
  };
}

interface RpcRequest {
  kind: "request";
  id: string | number;
  method: string;
  params: unknown;
}

interface RpcNotice {
  kind: "notification" | "response";
  method: string;
}

function parseMessage(
  value: unknown,
):
  | RpcRequest
  | RpcNotice
  | { error: { code: number; message: string; status: number }; id: string | number | null } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {
      error: { code: RPC.invalidRequest, message: "Invalid request", status: 400 },
      id: null,
    };
  }
  const record = value as Record<string, unknown>;
  const id = normalizeId(record.id);
  if ("id" in record && record.id !== undefined && id === undefined) {
    return {
      error: { code: RPC.invalidRequest, message: "Invalid request id", status: 400 },
      id: null,
    };
  }
  if (record.jsonrpc !== "2.0") {
    return {
      error: { code: RPC.invalidRequest, message: "Invalid request", status: 400 },
      id: id ?? null,
    };
  }
  const method = record.method;
  if (method === undefined && id !== undefined) {
    return { kind: "response", method: "" };
  }
  if (typeof method !== "string" || !/^[A-Za-z][A-Za-z0-9./_-]{0,127}$/.test(method)) {
    return {
      error: { code: RPC.invalidRequest, message: "Invalid method", status: 400 },
      id: id ?? null,
    };
  }
  if (id === undefined) return { kind: "notification", method };
  return { kind: "request", id, method, params: record.params };
}

function normalizeId(id: unknown): string | number | undefined {
  if (typeof id === "number" && Number.isSafeInteger(id)) return id;
  if (typeof id === "string" && id.length > 0 && id.length <= 128) return id;
  return undefined;
}

interface DispatchInput<TEnv> {
  plugin: Plugin<TEnv>;
  message: RpcRequest;
  env: TEnv;
  principal: Principal;
  request: Request;
  requestId: string;
  log: Logger;
  clock: () => number;
  limiter: RateLimiter;
  identity: string;
  defaultRateLimit: RateLimitPolicy;
  toolTimeoutMs: number;
  protocol: ProtocolVersion;
}

async function dispatch<TEnv>(input: DispatchInput<TEnv>): Promise<{
  status: number;
  protocol: ProtocolVersion;
  tool?: string;
  headers: Headers;
  body: { result: unknown } | { error: { code: number; message: string; data?: unknown } };
}> {
  const { message, plugin } = input;
  const params = asRecord(message.params);
  const headers = new Headers();
  switch (message.method) {
    case "initialize":
      return initialize(input, params);
    case "ping":
      return ok(input.protocol, {});
    case "tools/list":
      return listTools(input, params);
    case "tools/call":
      return callTool(input, params, headers);
    case "resources/list":
      return listNamed(
        input,
        params,
        plugin.resources.map((resource) => ({
          uri: resource.uri,
          name: resource.name,
          ...(resource.description ? { description: resource.description } : {}),
          mimeType: resource.mimeType,
        })),
        "resources",
      );
    case "resources/templates/list":
      return ok(input.protocol, { resourceTemplates: [] });
    case "resources/read":
      return readResource(input, params);
    case "prompts/list":
      return listNamed(
        input,
        params,
        plugin.prompts.map((prompt) => ({
          name: prompt.name,
          ...(prompt.description ? { description: prompt.description } : {}),
          arguments: prompt.arguments,
        })),
        "prompts",
      );
    case "prompts/get":
      return getPrompt(input, params);
    case "logging/setLevel": {
      const level = params?.level;
      if (typeof level !== "string" || !LOG_LEVELS.has(level)) {
        return err(input.protocol, RPC.invalidParams, "Invalid log level");
      }
      input.log.info("mcp.log_level", { level });
      return ok(input.protocol, {});
    }
    default:
      return err(input.protocol, RPC.methodNotFound, `Method not found: ${message.method}`);
  }
}

function initialize<TEnv>(
  input: DispatchInput<TEnv>,
  params: Record<string, unknown> | null,
): DispatchBody {
  if (!params) return err(input.protocol, RPC.invalidParams, "Invalid initialize params");
  const requested = params.protocolVersion;
  if (typeof requested !== "string") {
    return err(input.protocol, RPC.invalidParams, "protocolVersion is required");
  }
  const protocol = isProtocolVersion(requested) ? requested : PREFERRED_PROTOCOL_VERSION;
  const clientInfo = asRecord(params.clientInfo);
  if (
    !clientInfo ||
    typeof clientInfo.name !== "string" ||
    typeof clientInfo.version !== "string"
  ) {
    return err(protocol, RPC.invalidParams, "clientInfo.name and clientInfo.version are required");
  }
  if (clientInfo.name.length > 200 || clientInfo.version.length > 200) {
    return err(protocol, RPC.invalidParams, "clientInfo is too long");
  }
  if (params.capabilities !== undefined && asRecord(params.capabilities) === null) {
    return err(protocol, RPC.invalidParams, "capabilities must be an object");
  }
  const { plugin } = input;
  const capabilities: Record<string, unknown> = {
    tools: { listChanged: false },
    logging: {},
  };
  if (plugin.resources.length > 0) capabilities.resources = { listChanged: false };
  if (plugin.prompts.length > 0) capabilities.prompts = { listChanged: false };
  return ok(protocol, {
    protocolVersion: protocol,
    capabilities,
    serverInfo: {
      name: plugin.name,
      version: plugin.version,
      ...(plugin.title ? { title: plugin.title } : {}),
    },
    ...(plugin.instructions ? { instructions: plugin.instructions } : {}),
  });
}

function listTools<TEnv>(
  input: DispatchInput<TEnv>,
  params: Record<string, unknown> | null,
): DispatchBody {
  const cursor = readCursor(params);
  if (cursor === null) return err(input.protocol, RPC.invalidParams, "Invalid cursor");
  const slice = input.plugin.tools.slice(cursor, cursor + PAGE_SIZE);
  const next =
    cursor + PAGE_SIZE < input.plugin.tools.length ? encodeCursor(cursor + PAGE_SIZE) : undefined;
  return ok(input.protocol, {
    tools: slice.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
    })),
    ...(next ? { nextCursor: next } : {}),
  });
}

async function callTool<TEnv>(
  input: DispatchInput<TEnv>,
  params: Record<string, unknown> | null,
  headers: Headers,
): Promise<DispatchBody & { headers: Headers; tool?: string }> {
  if (!params || typeof params.name !== "string") {
    return {
      ...err(input.protocol, RPC.invalidParams, "tools/call requires a tool name"),
      headers,
    };
  }
  if (params.arguments !== undefined && asRecord(params.arguments) === null) {
    return {
      ...err(input.protocol, RPC.invalidParams, "tools/call arguments must be an object"),
      headers,
    };
  }
  const tool = input.plugin.tools.find((candidate) => candidate.name === params.name);
  if (!tool) {
    return {
      ...err(input.protocol, RPC.invalidParams, "Unknown tool"),
      headers,
      tool: params.name,
    };
  }
  if (!hasScopes(input.principal, tool.requiredScopes)) {
    return {
      ...err(input.protocol, RPC.unauthorized, "Forbidden", 403),
      headers,
      tool: tool.name,
    };
  }
  const policy = tool.rateLimit ?? input.defaultRateLimit;
  const now = input.clock();
  const decision = await input.limiter.consume(`tool:${input.identity}:${tool.name}`, policy, now);
  writeRateHeaders(headers, decision, now);
  if (!decision.allowed) {
    input.log.warn("mcp.rate_limit", { scope: "tool", tool: tool.name });
    const retryAfterMs = Math.max(0, decision.resetAt - now);
    headers.set("retry-after", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
    return {
      status: 429,
      protocol: input.protocol,
      tool: tool.name,
      headers,
      body: {
        error: {
          code: RPC.rateLimited,
          message: "Rate limit exceeded",
          data: { limit: decision.limit, retryAfterMs },
        },
      },
    };
  }
  const signal = AbortSignal.any([input.request.signal, AbortSignal.timeout(input.toolTimeoutMs)]);
  const ctx: ToolContext<TEnv> = {
    env: input.env,
    principal: input.principal,
    requestId: input.requestId,
    signal,
    log: input.log.child({ tool: tool.name }),
    now: input.clock,
  };
  try {
    const result = await raceSignal(tool.execute(params.arguments ?? {}, ctx), signal);
    return {
      status: 200,
      protocol: input.protocol,
      tool: tool.name,
      headers,
      body: { result },
    };
  } catch (error) {
    if (error instanceof ToolError) {
      return {
        status: 200,
        protocol: input.protocol,
        tool: tool.name,
        headers,
        body: {
          result: {
            content: [{ type: "text", text: error.message.slice(0, 4_000) }],
            isError: true,
          },
        },
      };
    }
    input.log.error("mcp.tool_failed", {
      tool: tool.name,
      err:
        error instanceof Error ? { name: error.name, message: error.message } : { name: "Error" },
    });
    return {
      status: 200,
      protocol: input.protocol,
      tool: tool.name,
      headers,
      body: {
        result: { content: [{ type: "text", text: "Internal error" }], isError: true },
      },
    };
  }
}

async function readResource<TEnv>(
  input: DispatchInput<TEnv>,
  params: Record<string, unknown> | null,
): Promise<DispatchBody> {
  if (!params || typeof params.uri !== "string" || params.uri.length > 2_048) {
    return err(input.protocol, RPC.invalidParams, "resources/read requires a uri");
  }
  try {
    const resource = await input.plugin.readResource(params.uri, contextFor(input));
    return ok(input.protocol, {
      contents: [{ uri: params.uri, mimeType: resource.mimeType, text: resource.text }],
    });
  } catch (error) {
    if (error instanceof ToolError && error.code === "not_found") {
      return err(input.protocol, RPC.resourceNotFound, "Resource not found");
    }
    if (error instanceof ToolError) return err(input.protocol, RPC.invalidParams, error.message);
    throw error;
  }
}

async function getPrompt<TEnv>(
  input: DispatchInput<TEnv>,
  params: Record<string, unknown> | null,
): Promise<DispatchBody> {
  if (!params || typeof params.name !== "string") {
    return err(input.protocol, RPC.invalidParams, "prompts/get requires a name");
  }
  if (params.arguments !== undefined && asRecord(params.arguments) === null) {
    return err(input.protocol, RPC.invalidParams, "prompts/get arguments must be an object");
  }
  try {
    const rendered = await input.plugin.renderPrompt(
      params.name,
      params.arguments ?? {},
      contextFor(input),
    );
    return ok(input.protocol, {
      ...(rendered.description ? { description: rendered.description } : {}),
      messages: rendered.messages,
    });
  } catch (error) {
    if (error instanceof ToolError && error.code === "unknown_prompt") {
      return err(input.protocol, RPC.invalidParams, "Unknown prompt");
    }
    if (error instanceof ToolError) return err(input.protocol, RPC.invalidParams, error.message);
    throw error;
  }
}

function listNamed<TEnv>(
  input: DispatchInput<TEnv>,
  params: Record<string, unknown> | null,
  items: unknown[],
  key: "resources" | "prompts",
): DispatchBody {
  if (params && "cursor" in params && params.cursor !== undefined) {
    return err(input.protocol, RPC.invalidParams, "Unexpected cursor");
  }
  return ok(input.protocol, { [key]: items });
}

function contextFor<TEnv>(input: DispatchInput<TEnv>): ToolContext<TEnv> {
  return {
    env: input.env,
    principal: input.principal,
    requestId: input.requestId,
    signal: input.request.signal,
    log: input.log,
    now: input.clock,
  };
}

async function raceSignal<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    pending.catch(() => undefined);
    throw new ToolError(signal.reason instanceof Error ? "Tool aborted" : "Tool timed out", {
      code: "timeout",
    });
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      pending.catch(() => undefined);
      reject(new ToolError("Tool timed out", { code: "timeout" }));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

type DispatchBody = {
  status: number;
  protocol: ProtocolVersion;
  tool?: string;
  headers: Headers;
  body: { result: unknown } | { error: { code: number; message: string; data?: unknown } };
};

function ok(protocol: ProtocolVersion, result: unknown): DispatchBody {
  return { status: 200, protocol, headers: new Headers(), body: { result } };
}

function err(protocol: ProtocolVersion, code: number, message: string, status = 200): DispatchBody {
  return { status, protocol, headers: new Headers(), body: { error: { code, message } } };
}

function rateLimited(
  decision: RateLimitDecision,
  protocol: ProtocolVersion,
  now: number,
): DispatchBody {
  const retryAfterMs = Math.max(0, decision.resetAt - now);
  const headers = new Headers();
  writeRateHeaders(headers, decision, now);
  headers.set("retry-after", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  return {
    status: 429,
    protocol,
    headers,
    body: {
      error: {
        code: RPC.rateLimited,
        message: "Rate limit exceeded",
        data: { limit: decision.limit, retryAfterMs },
      },
    },
  };
}

function writeRateHeaders(headers: Headers, decision: RateLimitDecision, now: number): void {
  headers.set("ratelimit-limit", String(decision.limit));
  if (decision.remaining !== null) headers.set("ratelimit-remaining", String(decision.remaining));
  headers.set("ratelimit-reset", String(Math.max(0, Math.ceil((decision.resetAt - now) / 1000))));
}

function jsonRpcResponse(id: string | number, dispatched: DispatchBody, asSse: boolean): Response {
  const payload = { jsonrpc: "2.0", id, ...dispatched.body };
  const headers = new Headers(dispatched.headers);
  headers.set("cache-control", "no-store");
  if (asSse) {
    headers.set("content-type", "text/event-stream; charset=utf-8");
    return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
      status: dispatched.status,
      headers,
    });
  }
  headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(payload), { status: dispatched.status, headers });
}

function metadataUrl(request: Request, endpoint: string): string {
  return `${new URL(request.url).origin}/.well-known/oauth-protected-resource${endpoint}`;
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  status: number,
  extra?: Headers,
): Response {
  const headers = extra ?? new Headers();
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), {
    status,
    headers,
  });
}

function metadataResponse<TEnv>(
  auth: Authenticator<TEnv>,
  request: Request,
  env: TEnv,
  endpoint: string,
): Response {
  if (auth.type !== "oauth" || !auth.authorizationServers) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  const servers = auth.authorizationServers(env);
  if (servers.length === 0) return Response.json({ error: "Not found" }, { status: 404 });
  const origin = new URL(request.url).origin;
  return Response.json({
    resource: `${origin}${endpoint}`,
    authorization_servers: servers,
    bearer_methods_supported: ["header"],
    ...(auth.scopesSupported && auth.scopesSupported.length > 0
      ? { scopes_supported: auth.scopesSupported }
      : {}),
  });
}

function originRejected(
  request: Request,
  exposure: "public" | "local",
  allowed: readonly string[],
): boolean {
  if (exposure === "public") return false;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  return !allowed.includes(origin);
}

function applyCors(
  headers: Headers,
  request: Request,
  exposure: "public" | "local",
  allowed: readonly string[],
): void {
  const origin = request.headers.get("origin");
  if (exposure === "public") {
    headers.set("access-control-allow-origin", "*");
  } else if (origin && allowed.includes(origin)) {
    headers.set("access-control-allow-origin", origin);
    headers.append("vary", "origin");
  }
  headers.set("access-control-allow-methods", "POST, GET, DELETE, OPTIONS");
  headers.set(
    "access-control-allow-headers",
    "content-type, accept, authorization, mcp-protocol-version, mcp-session-id, last-event-id, x-api-key",
  );
  headers.set(
    "access-control-expose-headers",
    "mcp-protocol-version, x-request-id, retry-after, ratelimit-limit, ratelimit-remaining, ratelimit-reset",
  );
  headers.set("access-control-max-age", "86400");
}

function rateIdentity(principal: Principal, request: Request): string {
  if (principal.type === "anonymous") return `ip:${clientAddress(request)}`;
  return `${principal.type}:${principal.id}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isProtocolVersion(value: unknown): value is ProtocolVersion {
  return (
    typeof value === "string" && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(value)
  );
}

function readCursor(params: Record<string, unknown> | null): number | null {
  if (!params || params.cursor === undefined) return 0;
  if (typeof params.cursor !== "string" || params.cursor.length > 64) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(params.cursor)) return null;
  try {
    const padded =
      params.cursor.replaceAll("-", "+").replaceAll("_", "/") +
      "=".repeat((4 - (params.cursor.length % 4)) % 4);
    const text = atob(padded);
    if (!/^\d+$/.test(text)) return null;
    const offset = Number(text);
    if (!Number.isSafeInteger(offset) || offset < 0) return null;
    return offset;
  } catch {
    return null;
  }
}

function encodeCursor(offset: number): string {
  return btoa(String(offset)).replaceAll("=", "");
}

function trimTrailingSlash(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.slice(0, -1);
  return pathname;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}
