import type { Logger } from "./logging.js";

export type JsonSchema = Record<string, unknown>;

export interface TextContent {
  type: "text";
  text: string;
}

export type ContentBlock = TextContent;

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface RateLimitPolicy {
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number | null;
  resetAt: number;
}

export interface Principal {
  id: string;
  type: "api-key" | "oauth" | "anonymous";
  scopes: readonly string[];
  name?: string;
}

export interface ToolContext<TEnv> {
  readonly env: TEnv;
  readonly principal: Principal;
  readonly requestId: string;
  readonly signal: AbortSignal;
  readonly log: Logger;
  readonly now: () => number;
}

export interface ToolCallResult {
  content: ContentBlock[];
  structuredContent?: unknown;
  isError: boolean;
}

export interface PromptMessage {
  role: "user" | "assistant";
  content: TextContent;
}

export interface PromptArgument {
  name: string;
  description?: string;
  required: boolean;
}

export interface KvListResult {
  keys: { name: string }[];
  list_complete: boolean;
  cursor?: string;
}

/** Structural subset of a Cloudflare KV namespace. Real bindings satisfy it. */
export interface KvNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<KvListResult>;
}

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface PluginExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"] as const;
export const PREFERRED_PROTOCOL_VERSION = "2025-06-18";
export const PLUGKIT_VERSION = "0.1.0";

export type ProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];

export const RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  unauthorized: -32001,
  rateLimited: -32029,
  resourceNotFound: -32002,
} as const;
