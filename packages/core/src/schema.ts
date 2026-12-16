import { z, type ZodType } from "zod";
import type { JsonSchema } from "./types.js";

export function inputJsonSchema(schema: ZodType): JsonSchema {
  return convert(schema, "input");
}

export function outputJsonSchema(schema: ZodType): JsonSchema {
  return convert(schema, "output");
}

function convert(schema: ZodType, io: "input" | "output"): JsonSchema {
  const json = z.toJSONSchema(schema, { target: "draft-07", io }) as JsonSchema;
  delete json.$schema;
  return json;
}

export function assertObjectSchema(schema: JsonSchema, label: string): void {
  if (schema.type !== "object") {
    throw new Error(`${label} must be a JSON object schema`);
  }
}

export function summarizeZodError(error: {
  issues: readonly { path: PropertyKey[]; code: string }[];
}): string {
  const parts = error.issues.slice(0, 8).map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
    return `${path}: ${issue.code}`;
  });
  const extra = error.issues.length > 8 ? ` (+${error.issues.length - 8} more)` : "";
  return `Invalid input: ${parts.join("; ")}${extra}`;
}
