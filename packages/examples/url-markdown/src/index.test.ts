import { ToolError } from "@plugkit/core";
import { assertMcpContract, createToolTester } from "@plugkit/testing";
import { describe, expect, it } from "vitest";
import { fetchPublicMarkdown } from "./fetch.js";
import { htmlToMarkdown, outlineMarkdown } from "./html.js";
import { createUrlMarkdownPlugin } from "./index.js";
import { assertPublicHttpUrl } from "./ssrf.js";

const html = `<!doctype html><html><head><title>Hello &amp; co</title><style>p{}</style></head>
<body><script>alert(1)</script><h1>Hello</h1>
<p>A <a href="https://example.com/docs">link</a> and <strong>bold</strong>.</p>
<a href="javascript:alert(1)">nope</a>
<ul><li>One</li><li>Two</li></ul>
<pre><code>x &lt; y</code></pre></body></html>`;

describe("html", () => {
  it("converts a page and drops scripts", () => {
    const result = htmlToMarkdown(html);
    expect(result.title).toBe("Hello & co");
    expect(result.markdown).toContain("# Hello");
    expect(result.markdown).toContain("[link](https://example.com/docs)");
    expect(result.markdown).toContain("**bold**");
    expect(result.markdown).toContain("- One");
    expect(result.markdown).toContain("x < y");
    expect(result.markdown).not.toContain("alert");
    expect(result.markdown).not.toContain("javascript:");
  });

  it("ignores headings inside fences", () => {
    expect(outlineMarkdown("# A\n\n```\n# not\n```\n## B")).toEqual([
      { depth: 1, text: "A" },
      { depth: 2, text: "B" },
    ]);
  });
});

describe("public url policy", () => {
  it("allows a normal https url and rejects local or tricky targets", () => {
    expect(assertPublicHttpUrl("https://example.com/a").hostname).toBe("example.com");
    const blocked = [
      "http://127.0.0.1/",
      "http://2130706433/",
      "http://0x7f.0.0.1/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "https://169.254.169.254/latest/meta-data",
      "http://localhost/",
      "http://foo.internal/",
      "http://user:pass@example.com/",
      "https://example.com:8443/a",
      "file:///etc/passwd",
      "http://10.1.2.3/",
      "http://192.168.1.1/",
      "http://0.0.0.0/",
    ];
    for (const input of blocked) {
      expect(() => assertPublicHttpUrl(input), input).toThrow(/not allowed/);
    }
  });
});

describe("fetchPublicMarkdown", () => {
  it("follows a safe redirect and converts html", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://example.com/start") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://example.com/done" },
        });
      }
      return new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    };
    const page = await fetchPublicMarkdown("https://example.com/start", {
      fetchImpl,
      resolve: async () => ["93.184.216.34"],
    });
    expect(page.finalUrl).toBe("https://example.com/done");
    expect(page.title).toBe("Hello & co");
    expect(page.markdown).toContain("# Hello");
  });

  it("refuses a redirect to a loopback address and a private DNS answer", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } });
    await expect(
      fetchPublicMarkdown("https://example.com/go", {
        fetchImpl,
        resolve: async () => ["93.184.216.34"],
      }),
    ).rejects.toBeInstanceOf(ToolError);

    await expect(
      fetchPublicMarkdown("https://rebind.example/", {
        fetchImpl: async () =>
          new Response("no", { status: 200, headers: { "content-type": "text/plain" } }),
        resolve: async () => ["10.0.0.8"],
      }),
    ).rejects.toThrow(/public address/);
  });

  it("rejects unsupported content types before returning a body", async () => {
    let cancelled = false;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("binary"));
        controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(
      fetchPublicMarkdown("https://example.com/file", {
        resolve: async () => ["93.184.216.34"],
        fetchImpl: async () =>
          new Response(body, { headers: { "content-type": "application/octet-stream" } }),
      }),
    ).rejects.toThrow(/content type/);
    expect(cancelled).toBe(true);
  });
});

describe("url markdown plugin", () => {
  it("satisfies the MCP contract", async () => {
    const plugin = createUrlMarkdownPlugin({
      resolve: async () => ["93.184.216.34"],
      fetchImpl: async () => new Response("hello", { headers: { "content-type": "text/plain" } }),
    });
    const tester = createToolTester(plugin);
    const result = await tester.call("fetch_markdown", { url: "https://example.com/hello" });
    expect(result.structuredContent).toMatchObject({
      markdown: "hello",
      contentType: "text/plain",
    });
    const blocked = await tester.call("fetch_markdown", { url: "http://127.0.0.1/" });
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0]?.text).toBe("URL is not allowed");
    await assertMcpContract(plugin, { expectedTools: ["fetch_markdown", "outline_markdown"] });
  });
});
