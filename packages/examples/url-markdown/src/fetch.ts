import { ToolError } from "@plugkit/core";
import { htmlToMarkdown } from "./html.js";
import { addressesArePublic, assertPublicHttpUrl, UnsafeUrlError } from "./ssrf.js";

export interface MarkdownPage {
  finalUrl: string;
  title: string;
  contentType: string;
  markdown: string;
  truncated: boolean;
}

const ALLOWED = new Set([
  "text/html",
  "application/xhtml+xml",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "application/json",
]);

export async function fetchPublicMarkdown(
  input: string,
  options?: {
    fetchImpl?: typeof fetch;
    resolve?: (hostname: string, signal: AbortSignal) => Promise<string[]>;
    maxBytes?: number;
    timeoutMs?: number;
    maxRedirects?: number;
    signal?: AbortSignal;
  },
): Promise<MarkdownPage> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const resolve =
    options?.resolve ?? ((hostname, signal) => resolveDoh(hostname, fetchImpl, signal));
  const maxBytes = clamp(options?.maxBytes ?? 100_000, 1_024, 200_000);
  const timeoutMs = clamp(options?.timeoutMs ?? 5_000, 100, 10_000);
  const maxRedirects = clamp(options?.maxRedirects ?? 2, 0, 3);
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let current: URL;
  try {
    current = assertPublicHttpUrl(input);
  } catch (error) {
    if (error instanceof UnsafeUrlError) throw new ToolError("URL is not allowed");
    throw error;
  }

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await assertResolved(current, resolve, signal);
    let response: Response;
    try {
      response = await fetchImpl(current, {
        method: "GET",
        redirect: "manual",
        signal,
        headers: {
          accept:
            "text/html, application/xhtml+xml, text/plain, text/markdown, application/json;q=0.5",
          "user-agent": "plugkit/0.1 (+https://plugkit.codebyben.dev)",
        },
      });
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw new ToolError("Could not fetch that URL");
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location || hop === maxRedirects) throw new ToolError("Too many redirects");
      try {
        current = assertPublicHttpUrl(new URL(location, current).href);
      } catch (error) {
        if (error instanceof UnsafeUrlError) throw new ToolError("Redirect target is not allowed");
        throw error;
      }
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ToolError(`Upstream responded with ${response.status}`);
    }
    const media = mediaType(response.headers.get("content-type"));
    if (
      !media ||
      !ALLOWED.has(media.type) ||
      (media.charset && media.charset !== "utf-8" && media.charset !== "us-ascii")
    ) {
      await response.body?.cancel();
      throw new ToolError("Unsupported content type");
    }
    const body = await readText(response, maxBytes);
    if (media.type === "text/html" || media.type === "application/xhtml+xml") {
      const converted = htmlToMarkdown(body.text, maxBytes);
      return {
        finalUrl: current.href,
        title: converted.title || current.hostname,
        contentType: media.type,
        markdown: converted.markdown,
        truncated: body.truncated || converted.truncated,
      };
    }
    const markdown =
      media.type === "application/json"
        ? "```json\n" + body.text.slice(0, maxBytes) + "\n```"
        : body.text.slice(0, maxBytes);
    return {
      finalUrl: current.href,
      title: current.hostname,
      contentType: media.type,
      markdown,
      truncated: body.truncated || body.text.length > maxBytes,
    };
  }
  throw new ToolError("Too many redirects");
}

export async function resolveDoh(
  hostname: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<string[]> {
  if (!/^[A-Za-z0-9._-]{1,253}$/.test(hostname)) throw new ToolError("Could not resolve host");
  const addresses: string[] = [];
  for (const type of ["A", "AAAA"]) {
    const endpoint = new URL("https://cloudflare-dns.com/dns-query");
    endpoint.searchParams.set("name", hostname);
    endpoint.searchParams.set("type", type);
    const response = await fetchImpl(endpoint, {
      headers: { accept: "application/dns-json" },
      redirect: "error",
      signal,
    });
    if (!response.ok) throw new ToolError("Could not resolve host");
    const payload = (await response.json()) as {
      Status?: number;
      Answer?: { type?: number; data?: string }[];
    };
    if (payload.Status !== 0) throw new ToolError("Host did not resolve");
    for (const answer of payload.Answer ?? []) {
      if ((answer.type === 1 || answer.type === 28) && typeof answer.data === "string")
        addresses.push(answer.data);
    }
  }
  if (addresses.length === 0) throw new ToolError("Host did not resolve");
  return addresses;
}

async function assertResolved(
  url: URL,
  resolve: (hostname: string, signal: AbortSignal) => Promise<string[]>,
  signal: AbortSignal,
): Promise<void> {
  const hostname = url.hostname.toLowerCase();
  if (hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return;
  let addresses: string[];
  try {
    addresses = await resolve(hostname, signal);
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw new ToolError("Could not resolve host");
  }
  if (!addressesArePublic(addresses))
    throw new ToolError("Host does not resolve to a public address");
}

async function readText(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    if (total + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(bytes), truncated };
}

function mediaType(header: string | null): { type: string; charset?: string } | null {
  if (!header) return null;
  const [type, ...params] = header.split(";").map((part) => part.trim().toLowerCase());
  if (!type || !/^[\w.+-]+\/[\w.+-]+$/.test(type)) return null;
  const charsetParam = params.find((param) => param.startsWith("charset="));
  const charset = charsetParam?.slice("charset=".length).replaceAll('"', "");
  return charset ? { type, charset } : { type };
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}
