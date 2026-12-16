import { assertMcpContract, createToolTester, memoryKv } from "@plugkit/testing";
import { describe, expect, it } from "vitest";
import { createNotesPlugin, type NotesEnv } from "./index.js";

const keys = JSON.stringify([
  { name: "reader", key: "notes-reader-key-01", scopes: ["notes.read"] },
  { name: "writer", key: "notes-writer-key-01", scopes: ["notes.read", "notes.write"] },
]);

function env(): NotesEnv {
  return { NOTES_KV: memoryKv(), API_KEYS: keys };
}

describe("notes plugin", () => {
  it("creates, lists, and deletes notes for a writer", async () => {
    const plugin = createNotesPlugin();
    const state = env();
    const tester = createToolTester(plugin, {
      env: state,
      clock: () => Date.parse("2026-12-16T12:00:00.000Z"),
    });
    const created = await tester.request(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "notes_create", arguments: { title: "Ship notes", body: "KV backed" } },
      },
      { headers: { "x-api-key": "notes-writer-key-01" } },
    );
    const note = (
      created.json as { result?: { structuredContent?: { id: string; title: string } } }
    ).result?.structuredContent;
    expect(note?.title).toBe("Ship notes");
    expect(created.text).not.toContain("notes-writer-key-01");

    const listed = await tester.call("notes_list", {});
    expect(listed.structuredContent).toMatchObject({
      notes: [{ id: note?.id, title: "Ship notes" }],
    });

    const fetched = await tester.call("notes_get", { id: note?.id });
    expect(fetched.structuredContent).toMatchObject({ body: "KV backed" });

    const removed = await tester.request(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "notes_delete", arguments: { id: note?.id } },
      },
      { headers: { authorization: "Bearer notes-writer-key-01" } },
    );
    expect(removed.status).toBe(200);
    expect((await tester.call("notes_get", { id: note?.id })).isError).toBe(true);
  });

  it("refuses writes from a read-only key and satisfies the contract", async () => {
    const plugin = createNotesPlugin();
    const state = env();
    const tester = createToolTester(plugin, { env: state });
    const denied = await tester.request(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "notes_create", arguments: { title: "Nope", body: "secret-body" } },
      },
      { headers: { "x-api-key": "notes-reader-key-01" } },
    );
    expect(denied.status).toBe(403);
    expect(denied.text).not.toContain("secret-body");
    await assertMcpContract(plugin, {
      env: state,
      headers: { authorization: "Bearer notes-reader-key-01" },
      expectedTools: ["notes_create", "notes_get", "notes_list", "notes_delete"],
    });
  });
});
