import {
  definePlugin,
  defineTool,
  ToolError,
  type RateLimitPolicy,
  type RuntimeTool,
} from "@plugkit/core";
import { z } from "zod";
import { fetchPublicMarkdown } from "./fetch.js";
import { outlineMarkdown } from "./html.js";
import { UnsafeUrlError } from "./ssrf.js";

const pageOutput = z.object({
  finalUrl: z.string(),
  title: z.string(),
  contentType: z.string(),
  markdown: z.string(),
  truncated: z.boolean(),
});

export function createFetchMarkdownTool<TEnv>(options?: {
  rateLimit?: RateLimitPolicy;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  resolve?: (hostname: string, signal: AbortSignal) => Promise<string[]>;
}): RuntimeTool<TEnv> {
  return defineTool({
    name: "fetch_markdown",
    description:
      "Fetch a public http or https URL on port 80 or 443 and return readable markdown. Private addresses, credentials, and other ports are refused.",
    input: z.object({ url: z.string().trim().min(1).max(2_048) }),
    output: pageOutput,
    annotations: {
      title: "Fetch markdown",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    rateLimit: options?.rateLimit ?? { limit: 20, windowMs: 60_000 },
    handler: async ({ input, ctx }) => {
      try {
        return await fetchPublicMarkdown(input.url, {
          fetchImpl: options?.fetchImpl,
          resolve: options?.resolve,
          maxBytes: options?.maxBytes,
          signal: ctx.signal,
        });
      } catch (error) {
        if (error instanceof UnsafeUrlError) throw new ToolError("URL is not allowed");
        throw error;
      }
    },
  });
}

export function createOutlineMarkdownTool<TEnv>(options?: {
  rateLimit?: RateLimitPolicy;
}): RuntimeTool<TEnv> {
  return defineTool({
    name: "outline_markdown",
    description: "List the headings in a markdown document. Fenced code blocks are ignored.",
    input: z.object({ markdown: z.string().max(50_000) }),
    output: z.object({
      headings: z.array(z.object({ depth: z.number().int(), text: z.string() })),
    }),
    annotations: {
      title: "Outline markdown",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    rateLimit: options?.rateLimit ?? { limit: 60, windowMs: 60_000 },
    handler: async ({ input }) => ({ headings: outlineMarkdown(input.markdown) }),
  });
}

export function createUrlMarkdownPlugin(options?: {
  fetchImpl?: typeof fetch;
  resolve?: (hostname: string, signal: AbortSignal) => Promise<string[]>;
}) {
  return definePlugin({
    name: "url-markdown",
    version: "0.1.0",
    title: "URL to markdown",
    description: "Read public web pages as markdown.",
    instructions:
      "Only public http(s) URLs on ports 80 and 443 are fetched. The tool does not execute page scripts.",
    tools: [createFetchMarkdownTool(options), createOutlineMarkdownTool()],
  });
}

export { fetchPublicMarkdown } from "./fetch.js";
export { htmlToMarkdown, outlineMarkdown } from "./html.js";
export { assertPublicHttpUrl, UnsafeUrlError } from "./ssrf.js";
