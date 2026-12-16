import {
  apiKeyAuth,
  definePlugin,
  defineTool,
  ToolError,
  type KvNamespace,
  type RateLimitPolicy,
  type RuntimeTool,
} from "@plugkit/core";
import { z } from "zod";

export interface NotesEnv {
  NOTES_KV: KvNamespace;
  API_KEYS?: string;
}

const titleSchema = z.string().trim().min(1).max(200);
const bodySchema = z.string().max(20_000);
const idSchema = z.string().uuid();

const noteSchema = z.object({
  id: idSchema,
  title: titleSchema,
  body: bodySchema,
  updatedAt: z.string().datetime(),
});

const summarySchema = z.object({
  id: idSchema,
  title: titleSchema,
  updatedAt: z.string().datetime(),
});

export function createNotesPlugin(options?: { rateLimit?: RateLimitPolicy }) {
  const limit = options?.rateLimit ?? { limit: 60, windowMs: 60_000 };
  return definePlugin<NotesEnv>({
    name: "notes",
    version: "0.1.0",
    title: "Notes",
    description: "Notes stored in a Cloudflare KV namespace.",
    instructions:
      "notes.read can list and fetch. notes.write can create and delete. Keys never leave the worker.",
    auth: apiKeyAuth<NotesEnv>({ keys: (env) => env.API_KEYS }),
    tools: [createTool(limit), getTool(limit), listTool(limit), deleteTool(limit)],
  });
}

function createTool(rateLimit: RateLimitPolicy): RuntimeTool<NotesEnv> {
  return defineTool({
    name: "notes_create",
    description: "Create a note and return its id.",
    input: z.object({ title: titleSchema, body: bodySchema }),
    output: noteSchema,
    requiredScopes: ["notes.write"],
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    rateLimit,
    handler: async ({ input, ctx }) => {
      const note = {
        id: crypto.randomUUID(),
        title: input.title,
        body: input.body,
        updatedAt: new Date(ctx.now()).toISOString(),
      };
      await ctx.env.NOTES_KV.put(storageKey(note.id), JSON.stringify(note));
      return note;
    },
  });
}

function getTool(rateLimit: RateLimitPolicy): RuntimeTool<NotesEnv> {
  return defineTool({
    name: "notes_get",
    description: "Fetch one note by id.",
    input: z.object({ id: idSchema }),
    output: noteSchema,
    requiredScopes: ["notes.read"],
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    rateLimit,
    handler: async ({ input, ctx }) => readNote(ctx.env.NOTES_KV, input.id),
  });
}

function listTool(rateLimit: RateLimitPolicy): RuntimeTool<NotesEnv> {
  return defineTool({
    name: "notes_list",
    description: "List note titles. Bodies are omitted.",
    input: z.object({ limit: z.number().int().min(1).max(50).default(20) }),
    output: z.object({ notes: z.array(summarySchema) }),
    requiredScopes: ["notes.read"],
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    rateLimit,
    handler: async ({ input, ctx }) => {
      const listed = await ctx.env.NOTES_KV.list({ prefix: "note:", limit: input.limit });
      const notes = [];
      for (const item of listed.keys) {
        const raw = await ctx.env.NOTES_KV.get(item.name);
        if (!raw) continue;
        const parsed = summarySchema.safeParse(parseJson(raw));
        if (parsed.success) notes.push(parsed.data);
      }
      return { notes };
    },
  });
}

function deleteTool(rateLimit: RateLimitPolicy): RuntimeTool<NotesEnv> {
  return defineTool({
    name: "notes_delete",
    description: "Delete a note by id.",
    input: z.object({ id: idSchema }),
    output: z.object({ deleted: z.literal(true), id: idSchema }),
    requiredScopes: ["notes.write"],
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    rateLimit,
    handler: async ({ input, ctx }) => {
      const key = storageKey(input.id);
      const existing = await ctx.env.NOTES_KV.get(key);
      if (!existing) throw new ToolError("Note not found");
      await ctx.env.NOTES_KV.delete(key);
      return { deleted: true as const, id: input.id };
    },
  });
}

async function readNote(kv: KvNamespace, id: string) {
  const raw = await kv.get(storageKey(id));
  if (!raw) throw new ToolError("Note not found");
  const parsed = noteSchema.safeParse(parseJson(raw));
  if (!parsed.success) throw new ToolError("Note is unreadable");
  return parsed.data;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ToolError("Note is unreadable");
  }
}

function storageKey(id: string): string {
  return `note:${id}`;
}
