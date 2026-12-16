import { definePlugin, defineTool } from "@plugkit/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { assertMcpContract, createToolTester, memoryKv } from "./index.js";

describe("testing helpers", () => {
  it("calls tools directly and speaks MCP", async () => {
    const plugin = definePlugin({
      name: "sample",
      version: "0.1.0",
      tools: [
        defineTool({
          name: "echo",
          description: "Echo",
          input: z.object({ message: z.string() }),
          handler: async ({ input }) => ({ message: input.message }),
        }),
      ],
    });
    const tester = createToolTester(plugin);
    const result = await tester.call("echo", { message: "ok" });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({ message: "ok" });
    await assertMcpContract(plugin, { expectedTools: ["echo"] });
  });

  it("stores values in the memory KV until they expire", async () => {
    const kv = memoryKv();
    await kv.put("note:1", "a", { expirationTtl: 1 });
    expect(await kv.get("note:1")).toBe("a");
    const listed = await kv.list({ prefix: "note:" });
    expect(listed.keys.map((key) => key.name)).toEqual(["note:1"]);
    await kv.delete("note:1");
    expect(await kv.get("note:1")).toBeNull();
  });
});
