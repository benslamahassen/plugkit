import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { runCreate } from "./create.js";
import { startInspector } from "./inspect.js";
import { INSPECTOR_SCRIPT } from "./inspector-page.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("create-plugkit", () => {
  it("writes a plugin and refuses to overwrite it", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "plugkit-"));
    directories.push(parent);
    const target = path.join(parent, "My Plugin");
    await runCreate([target, "--core", path.resolve("packages/core")]);
    const source = await readFile(path.join(target, "src/index.ts"), "utf8");
    expect(source).toContain('name: "echo"');
    const manifest = JSON.parse(await readFile(path.join(target, "package.json"), "utf8")) as {
      name: string;
      dependencies: Record<string, string>;
    };
    expect(manifest.name).toBe("my-plugin");
    expect(manifest.dependencies["@plugkit/core"]).toMatch(/^file:/);
    await expect(runCreate([target])).rejects.toThrow(/not empty/);
  });

  it("rejects the filesystem root", async () => {
    await expect(runCreate(["/"])).rejects.toThrow(/root/);
  });

  it("records registry versions when no local core path is given", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "plugkit-"));
    directories.push(parent);
    const target = path.join(parent, "registry-plugin");
    await runCreate([target]);
    const manifest = JSON.parse(await readFile(path.join(target, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(manifest.dependencies["@plugkit/core"]).toBe("^0.1.0");
    expect(manifest.devDependencies["@plugkit/testing"]).toBe("^0.1.0");
  });
});

describe("inspector", () => {
  it("proxies only the configured MCP url", async () => {
    const seen: string[] = [];
    const upstream = createServer((request, response) => {
      seen.push(request.url ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } }),
      );
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("upstream failed");
    const inspector = await startInspector({ url: `http://127.0.0.1:${address.port}/mcp` });
    try {
      const page = await fetch(`${inspector.url}/`);
      expect(await page.text()).toContain("#7C5CFF");
      expect(INSPECTOR_SCRIPT).not.toContain("innerHTML");
      const rpc = await fetch(`${inspector.url}/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer local-test-key-0001",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      });
      expect(rpc.status).toBe(200);
      expect(seen).toEqual(["/mcp"]);
      const missing = await fetch(`${inspector.url}/rpc?url=https://evil.example`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(missing.status).toBe(200);
      expect(seen).toEqual(["/mcp", "/mcp"]);
      const bad = await fetch(`${inspector.url}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "[",
      });
      expect(bad.status).toBe(400);
      const batch = await fetch(`${inspector.url}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "[]",
      });
      expect(batch.status).toBe(400);
      expect((await fetch(`${inspector.url}/nope`)).status).toBe(404);
      const foreign = await fetch(`${inspector.url}/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      expect(foreign.status).toBe(403);
      const plain = await fetch(`${inspector.url}/rpc`, {
        method: "POST",
        headers: { "content-type": "text/plain", origin: "http://127.0.0.1" },
        body: "{}",
      });
      expect(plain.status).toBe(415);
      expect(seen).toEqual(["/mcp", "/mcp"]);
    } finally {
      await inspector.close();
      await new Promise<void>((resolve, reject) =>
        upstream.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("rejects credential and non-http targets", async () => {
    await expect(startInspector({ url: "http://user:secret@127.0.0.1/mcp" })).rejects.toThrow(
      /credentials/,
    );
    await expect(startInspector({ url: "file:///tmp/mcp" })).rejects.toThrow(/http/);
  });
});
