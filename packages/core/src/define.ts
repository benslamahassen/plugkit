import type { ZodType } from "zod";
import type { Authenticator } from "./auth-types.js";
import { anonymousAuth } from "./auth.js";
import { ToolContent, ToolError } from "./errors.js";
import {
  assertObjectSchema,
  inputJsonSchema,
  outputJsonSchema,
  summarizeZodError,
} from "./schema.js";
import type {
  ContentBlock,
  JsonSchema,
  PromptArgument,
  PromptMessage,
  RateLimitPolicy,
  ToolAnnotations,
  ToolCallResult,
  ToolContext,
} from "./types.js";
import { PREFERRED_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "./types.js";
import { assertRateLimitPolicy } from "./ratelimit.js";

const NAME = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const RESOURCE_URI = /^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s]{1,2000}$/;
const MAX_RESULT_CHARS = 512_000;

export interface RuntimeTool<TEnv> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly outputSchema?: JsonSchema;
  readonly annotations?: ToolAnnotations;
  readonly rateLimit?: RateLimitPolicy;
  readonly requiredScopes: readonly string[];
  execute(input: unknown, ctx: ToolContext<TEnv>): Promise<ToolCallResult>;
}

export interface RuntimeResource<TEnv> {
  readonly uri: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType: string;
  read(ctx: ToolContext<TEnv>): Promise<{ text: string }>;
}

export interface RuntimePrompt<TEnv> {
  readonly name: string;
  readonly description?: string;
  readonly arguments: readonly PromptArgument[];
  render(
    input: unknown,
    ctx: ToolContext<TEnv>,
  ): Promise<{ description?: string; messages: PromptMessage[] }>;
}

export interface PluginManifest {
  name: string;
  version: string;
  title?: string;
  description?: string;
  instructions?: string;
  protocol: { preferred: string; versions: readonly string[] };
  transport: { type: "streamable-http"; endpoint: string; session: "stateless" };
  auth: { type: "none" | "api-key" | "oauth" };
  tools: {
    name: string;
    description: string;
    inputSchema: JsonSchema;
    outputSchema?: JsonSchema;
    annotations?: ToolAnnotations;
    rateLimit?: RateLimitPolicy;
    requiredScopes: readonly string[];
  }[];
  resources: { uri: string; name: string; description?: string; mimeType: string }[];
  prompts: { name: string; description?: string; arguments: readonly PromptArgument[] }[];
}

export interface Plugin<TEnv> {
  readonly name: string;
  readonly version: string;
  readonly title?: string;
  readonly description?: string;
  readonly instructions?: string;
  readonly auth: Authenticator<TEnv>;
  readonly tools: readonly RuntimeTool<TEnv>[];
  readonly resources: readonly RuntimeResource<TEnv>[];
  readonly prompts: readonly RuntimePrompt<TEnv>[];
  manifest(options?: { endpoint?: string }): PluginManifest;
  callTool(name: string, input: unknown, ctx: ToolContext<TEnv>): Promise<ToolCallResult>;
  readResource(uri: string, ctx: ToolContext<TEnv>): Promise<{ text: string; mimeType: string }>;
  renderPrompt(
    name: string,
    input: unknown,
    ctx: ToolContext<TEnv>,
  ): Promise<{ description?: string; messages: PromptMessage[] }>;
}

export function defineTool<TEnv, TInput, TOutput>(config: {
  name: string;
  description: string;
  input: ZodType<TInput>;
  output?: ZodType<TOutput>;
  annotations?: ToolAnnotations;
  rateLimit?: RateLimitPolicy;
  requiredScopes?: readonly string[];
  handler: (args: { input: TInput; ctx: ToolContext<TEnv> }) => Promise<TOutput | ToolContent>;
}): RuntimeTool<TEnv> {
  assertName(config.name, "Tool");
  assertDescription(config.description, `Tool ${config.name}`);
  if (config.rateLimit) assertRateLimitPolicy(config.rateLimit, `Tool ${config.name}`);
  const inputSchema = safeSchema(() => inputJsonSchema(config.input), config.name, "input");
  assertObjectSchema(inputSchema, `Tool ${config.name} input`);
  const outputSchema = config.output
    ? safeSchema(() => outputJsonSchema(config.output as ZodType), config.name, "output")
    : undefined;
  const annotations = sanitizeAnnotations(config.annotations);
  const requiredScopes = [...(config.requiredScopes ?? [])];
  for (const scope of requiredScopes) {
    if (!/^[a-z0-9:._-]{1,64}$/i.test(scope)) {
      throw new Error(`Tool ${config.name} has an invalid scope`);
    }
  }
  return {
    name: config.name,
    description: config.description,
    inputSchema,
    ...(outputSchema ? { outputSchema } : {}),
    ...(annotations ? { annotations } : {}),
    ...(config.rateLimit ? { rateLimit: config.rateLimit } : {}),
    requiredScopes,
    async execute(input, ctx) {
      const parsed = config.input.safeParse(input === undefined ? {} : input);
      if (!parsed.success) return errorResult(summarizeZodError(parsed.error));
      try {
        const value = await config.handler({ input: parsed.data, ctx });
        if (value instanceof ToolContent) {
          if (config.output && value.structuredContent !== undefined) {
            const structured = config.output.safeParse(value.structuredContent);
            if (!structured.success) return errorResult("Tool output failed validation");
          }
          return guardSize({
            content: value.content,
            ...(value.structuredContent !== undefined
              ? { structuredContent: value.structuredContent }
              : {}),
            isError: false,
          });
        }
        if (config.output) {
          const structured = config.output.safeParse(value);
          if (!structured.success) return errorResult("Tool output failed validation");
          return guardSize(wrapValue(structured.data));
        }
        return guardSize(wrapValue(value));
      } catch (error) {
        if (error instanceof ToolError) return errorResult(error.message);
        throw error;
      }
    },
  };
}

export function defineResource<TEnv>(config: {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  read: (ctx: ToolContext<TEnv>) => Promise<{ text: string }>;
}): RuntimeResource<TEnv> {
  if (!RESOURCE_URI.test(config.uri)) throw new Error(`Invalid resource URI: ${config.uri}`);
  assertName(config.name, "Resource");
  if (config.description) assertDescription(config.description, `Resource ${config.name}`);
  const mimeType = config.mimeType ?? "text/plain";
  if (!/^[\w!#$&^_.+-]+\/[\w!#$&^_.+-]+$/.test(mimeType)) {
    throw new Error(`Resource ${config.name} has an invalid media type`);
  }
  return {
    uri: config.uri,
    name: config.name,
    ...(config.description ? { description: config.description } : {}),
    mimeType,
    async read(ctx) {
      const body = await config.read(ctx);
      if (typeof body.text !== "string") throw new ToolError("Resource did not return text");
      if (body.text.length > 256_000) throw new ToolError("Resource exceeded the size limit");
      return { text: body.text };
    },
  };
}

export function definePrompt<TEnv, TInput>(config: {
  name: string;
  description?: string;
  args?: ZodType<TInput>;
  render: (args: { input: TInput; ctx: ToolContext<TEnv> }) => Promise<{
    description?: string;
    messages: PromptMessage[];
  }>;
}): RuntimePrompt<TEnv> {
  assertName(config.name, "Prompt");
  if (config.description) assertDescription(config.description, `Prompt ${config.name}`);
  const schema = config.args ? inputJsonSchema(config.args) : undefined;
  if (schema) assertObjectSchema(schema, `Prompt ${config.name}`);
  return {
    name: config.name,
    ...(config.description ? { description: config.description } : {}),
    arguments: schema ? argumentsFromSchema(schema) : [],
    async render(input, ctx) {
      const parsed = config.args
        ? config.args.safeParse(input === undefined ? {} : input)
        : { success: true as const, data: {} as TInput };
      if (!parsed.success) throw new ToolError(summarizeZodError(parsed.error));
      const rendered = await config.render({ input: parsed.data, ctx });
      if (!Array.isArray(rendered.messages) || rendered.messages.length === 0) {
        throw new ToolError("Prompt returned no messages");
      }
      if (rendered.messages.length > 20) throw new ToolError("Prompt returned too many messages");
      for (const message of rendered.messages) {
        if (message.role !== "user" && message.role !== "assistant") {
          throw new ToolError("Prompt message role is invalid");
        }
        if (message.content.type !== "text" || typeof message.content.text !== "string") {
          throw new ToolError("Prompt message content is invalid");
        }
        if (message.content.text.length > 32_000) throw new ToolError("Prompt message is too long");
      }
      return rendered;
    },
  };
}

export function definePlugin<TEnv>(config: {
  name: string;
  version: string;
  title?: string;
  description?: string;
  instructions?: string;
  auth?: Authenticator<TEnv>;
  tools?: readonly RuntimeTool<TEnv>[];
  resources?: readonly RuntimeResource<TEnv>[];
  prompts?: readonly RuntimePrompt<TEnv>[];
}): Plugin<TEnv> {
  assertName(config.name, "Plugin");
  if (!VERSION.test(config.version)) throw new Error("Plugin version must be semver");
  if (config.title && config.title.length > 120) throw new Error("Plugin title is too long");
  if (config.description) assertDescription(config.description, "Plugin");
  if (config.instructions && config.instructions.length > 4_000) {
    throw new Error("Plugin instructions are too long");
  }
  const tools = [...(config.tools ?? [])];
  const resources = [...(config.resources ?? [])];
  const prompts = [...(config.prompts ?? [])];
  assertUnique(
    tools.map((tool) => tool.name),
    "tool",
  );
  assertUnique(
    resources.map((resource) => resource.uri),
    "resource URI",
  );
  assertUnique(
    prompts.map((prompt) => prompt.name),
    "prompt",
  );
  const auth = config.auth ?? anonymousAuth<TEnv>();
  const plugin: Plugin<TEnv> = {
    name: config.name,
    version: config.version,
    ...(config.title ? { title: config.title } : {}),
    ...(config.description ? { description: config.description } : {}),
    ...(config.instructions ? { instructions: config.instructions } : {}),
    auth,
    tools,
    resources,
    prompts,
    manifest(options) {
      const endpoint = options?.endpoint ?? "/mcp";
      return {
        name: config.name,
        version: config.version,
        ...(config.title ? { title: config.title } : {}),
        ...(config.description ? { description: config.description } : {}),
        ...(config.instructions ? { instructions: config.instructions } : {}),
        protocol: {
          preferred: PREFERRED_PROTOCOL_VERSION,
          versions: SUPPORTED_PROTOCOL_VERSIONS,
        },
        transport: { type: "streamable-http", endpoint, session: "stateless" },
        auth: { type: auth.type },
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
          ...(tool.rateLimit ? { rateLimit: tool.rateLimit } : {}),
          requiredScopes: tool.requiredScopes,
        })),
        resources: resources.map((resource) => ({
          uri: resource.uri,
          name: resource.name,
          ...(resource.description ? { description: resource.description } : {}),
          mimeType: resource.mimeType,
        })),
        prompts: prompts.map((prompt) => ({
          name: prompt.name,
          ...(prompt.description ? { description: prompt.description } : {}),
          arguments: prompt.arguments,
        })),
      };
    },
    async callTool(name, input, ctx) {
      const tool = tools.find((candidate) => candidate.name === name);
      if (!tool) throw new ToolError(`Unknown tool: ${name}`, { code: "unknown_tool" });
      return tool.execute(input, ctx);
    },
    async readResource(uri, ctx) {
      const resource = resources.find((candidate) => candidate.uri === uri);
      if (!resource) throw new ToolError(`Unknown resource: ${uri}`, { code: "not_found" });
      const body = await resource.read(ctx);
      return { text: body.text, mimeType: resource.mimeType };
    },
    async renderPrompt(name, input, ctx) {
      const prompt = prompts.find((candidate) => candidate.name === name);
      if (!prompt) throw new ToolError(`Unknown prompt: ${name}`, { code: "unknown_prompt" });
      return prompt.render(input, ctx);
    },
  };
  return plugin;
}

function wrapValue(value: unknown): ToolCallResult {
  if (typeof value === "string") {
    return { content: [{ type: "text", text: value }], isError: false };
  }
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) ?? "null" }],
    structuredContent: value,
    isError: false,
  };
}

function errorResult(message: string): ToolCallResult {
  return { content: [{ type: "text", text: message.slice(0, 4_000) }], isError: true };
}

function guardSize(result: ToolCallResult): ToolCallResult {
  const encoded = JSON.stringify(result);
  if (encoded.length > MAX_RESULT_CHARS) return errorResult("Tool result exceeded the size limit");
  return result;
}

function assertName(name: string, label: string): void {
  if (!NAME.test(name)) {
    throw new Error(`${label} name must match ${NAME.source}`);
  }
}

function assertDescription(description: string, label: string): void {
  if (description.trim().length === 0 || description.length > 1_024) {
    throw new Error(`${label} description must be 1 to 1024 characters`);
  }
}

function assertUnique(values: string[], label: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`Duplicate ${label}: ${value}`);
    seen.add(value);
  }
}

function sanitizeAnnotations(
  annotations: ToolAnnotations | undefined,
): ToolAnnotations | undefined {
  if (!annotations) return undefined;
  const clean: ToolAnnotations = {};
  if (annotations.title !== undefined) {
    if (annotations.title.length === 0 || annotations.title.length > 120) {
      throw new Error("Tool annotation title must be 1 to 120 characters");
    }
    clean.title = annotations.title;
  }
  for (const key of [
    "readOnlyHint",
    "destructiveHint",
    "idempotentHint",
    "openWorldHint",
  ] as const) {
    const value = annotations[key];
    if (value !== undefined) {
      if (typeof value !== "boolean") throw new Error(`Tool annotation ${key} must be a boolean`);
      clean[key] = value;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function argumentsFromSchema(schema: JsonSchema): PromptArgument[] {
  const properties = schema.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return [];
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  return Object.entries(properties as Record<string, JsonSchema>).map(([name, property]) => {
    const description = typeof property.description === "string" ? property.description : undefined;
    return {
      name,
      required: required.has(name),
      ...(description ? { description } : {}),
    };
  });
}

function safeSchema(produce: () => JsonSchema, name: string, kind: string): JsonSchema {
  try {
    return produce();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unrepresentable schema";
    throw new Error(`Tool ${name} ${kind} schema cannot be converted to JSON Schema: ${message}`);
  }
}

export function textContent(text: string): ContentBlock {
  return { type: "text", text };
}
