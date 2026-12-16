import { HttpError } from "./errors.js";
import { RPC } from "./types.js";

export function applySecurityHeaders(headers: Headers): void {
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-frame-options", "DENY");
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
}

export function clientAddress(request: Request): string {
  const value = request.headers.get("cf-connecting-ip");
  if (value && /^[A-Za-z0-9:.]{1,64}$/.test(value)) return value;
  return "unknown";
}

export async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  const contentType = request.headers.get("content-type");
  if (!isJsonContentType(contentType)) {
    throw new HttpError(415, "Content-Type must be application/json");
  }
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    if (!/^\d+$/.test(declared) || Number(declared) > maxBytes) {
      throw new HttpError(413, "Payload too large", { rpcCode: RPC.invalidRequest });
    }
  }
  if (!request.body) {
    throw new HttpError(400, "Missing request body", { rpcCode: RPC.parseError });
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new HttpError(413, "Payload too large", { rpcCode: RPC.invalidRequest });
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Could not read request body", { rpcCode: RPC.parseError });
  }
  const bytes = concat(chunks);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new HttpError(400, "Request body is not valid UTF-8", { rpcCode: RPC.parseError });
  }
  if (text.trim() === "") {
    throw new HttpError(400, "Empty request body", { rpcCode: RPC.parseError });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "Request body is not valid JSON", { rpcCode: RPC.parseError });
  }
}

export function accepts(header: string | null, mediaType: string): boolean {
  if (!header) return false;
  return header.split(",").some((part) => part.split(";")[0]?.trim().toLowerCase() === mediaType);
}

export function normalizeEndpoint(endpoint: string): string {
  if (
    !endpoint.startsWith("/") ||
    endpoint.includes("?") ||
    endpoint.includes("#") ||
    endpoint.includes("//")
  ) {
    throw new Error("MCP endpoint must be an absolute path");
  }
  const trimmed = endpoint.length > 1 && endpoint.endsWith("/") ? endpoint.slice(0, -1) : endpoint;
  if (trimmed === "/") return "/";
  const parts = trimmed.slice(1).split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error("MCP endpoint must be an absolute path");
  }
  return trimmed;
}

function isJsonContentType(header: string | null): boolean {
  if (!header) return false;
  const [type, ...params] = header.split(";").map((part) => part.trim().toLowerCase());
  if (type !== "application/json") return false;
  return params.every((param) => param === "" || param === "charset=utf-8");
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
