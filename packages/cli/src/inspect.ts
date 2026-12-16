import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";
import { INSPECTOR_SCRIPT, inspectorPage } from "./inspector-page.js";

const MAX_BODY = 1_000_000;
const MAX_RESPONSE = 2_000_000;

export interface Inspector {
  url: string;
  close(): Promise<void>;
}

export async function startInspector(options: { url: string; port?: number }): Promise<Inspector> {
  const target = assertTarget(options.url);
  const server = createServer((request, response) => {
    void handle(request, response, target).catch(() => {
      if (!response.headersSent) {
        response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      }
      response.end("Inspector request failed");
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Inspector failed to bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

export async function runInspect(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      url: { type: "string" },
      port: { type: "string", default: "3210" },
    },
  });
  if (!values.url) throw new Error("Usage: plugkit inspect --url <mcp-url> [--port 3210]");
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
  const inspector = await startInspector({ url: values.url, port });
  process.stdout.write(`Inspector at ${inspector.url}\n`);
  await new Promise(() => undefined);
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  target: URL,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (request.method === "GET" && url.pathname === "/") {
    return send(response, 200, "text/html; charset=utf-8", inspectorPage());
  }
  if (request.method === "GET" && url.pathname === "/inspector.js") {
    return send(response, 200, "text/javascript; charset=utf-8", INSPECTOR_SCRIPT);
  }
  if (request.method === "POST" && url.pathname === "/rpc") {
    if (!localOrigin(request.headers.origin)) {
      return send(response, 403, "text/plain; charset=utf-8", "Forbidden origin");
    }
    const contentType = headerValue(request.headers["content-type"]);
    if (!contentType.toLowerCase().startsWith("application/json")) {
      return send(
        response,
        415,
        "text/plain; charset=utf-8",
        "Content-Type must be application/json",
      );
    }
    const body = await readBody(request, MAX_BODY);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return send(
        response,
        400,
        "application/json; charset=utf-8",
        JSON.stringify({ error: "Invalid JSON" }),
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return send(
        response,
        400,
        "application/json; charset=utf-8",
        JSON.stringify({ error: "Expected one JSON-RPC object" }),
      );
    }
    const authorization = request.headers.authorization;
    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    });
    if (typeof authorization === "string" && /^Bearer\s+\S+$/i.test(authorization)) {
      headers.set("authorization", authorization);
    }
    const upstream = await fetch(target, {
      method: "POST",
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    const text = await readResponse(upstream, MAX_RESPONSE);
    const type = upstream.headers.get("content-type") ?? "application/json; charset=utf-8";
    response.writeHead(upstream.status, {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(text);
    return;
  }
  send(response, 404, "text/plain; charset=utf-8", "Not found");
}

function localOrigin(origin: string | string[] | undefined): boolean {
  const value = headerValue(origin);
  if (!value) return true;
  try {
    const parsed = new URL(value);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  } catch {
    return false;
  }
}

function headerValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function assertTarget(input: string): URL {
  const url = new URL(input);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new Error("Inspector URL must be an http(s) URL without credentials");
  }
  return url;
}

function send(response: ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy":
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  response.end(body);
}

async function readBody(request: IncomingMessage, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.byteLength;
    if (total > max) throw new Error("Request body is too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readResponse(response: Response, max: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new Error("Upstream response is too large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
