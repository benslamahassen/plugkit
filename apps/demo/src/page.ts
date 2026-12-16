export function renderHome(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>plugkit</title>
  <meta name="description" content="TypeScript framework for MCP servers and AI plugins on Cloudflare Workers.">
  <link rel="canonical" href="https://plugkit.codebyben.dev/">
  <style>
    :root {
      color-scheme: dark;
      --bg: #0c0b10;
      --raise: #14131a;
      --line: #2a2833;
      --text: #f3efe6;
      --muted: #9b97a6;
      --accent: #7C5CFF;
      --ok: #8fd6b4;
      --bad: #ff8f8f;
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font: 17px/1.55 ui-sans-serif, system-ui, sans-serif;
    }
    a { color: var(--accent); text-decoration-thickness: 1px; text-underline-offset: 3px; }
    header, main, footer { width: min(1080px, calc(100% - 32px)); margin: 0 auto; }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      padding: 22px 0;
      border-bottom: 1px solid var(--line);
    }
    nav { display: flex; gap: 18px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
    nav a { color: var(--text); text-decoration: none; }
    nav a:hover { color: var(--accent); }
    .mark { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: 0.16em; font-size: 13px; }
    .hero { padding: 64px 0 28px; max-width: 760px; }
    .kicker { font-family: ui-monospace, Menlo, Consolas, monospace; color: var(--accent); font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; }
    h1 { font-family: Palatino, "Iowan Old Style", "Palatino Linotype", Georgia, serif; font-weight: 500; font-size: clamp(40px, 6vw, 68px); line-height: 0.98; letter-spacing: -0.03em; margin: 12px 0; }
    .lede { font-size: 19px; color: var(--muted); max-width: 62ch; }
    .endpoint { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin: 22px 0; }
    code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .pill { border: 1px solid var(--line); background: var(--raise); padding: 8px 12px; color: var(--text); font-size: 13px; }
    .actions { display: flex; gap: 18px; align-items: center; }
    .actions a.button { background: var(--accent); color: white; text-decoration: none; padding: 10px 14px; }
    section { padding: 28px 0 8px; }
    h2 { font-family: Palatino, Georgia, serif; font-weight: 500; font-size: 32px; margin: 0 0 8px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; }
    .card { border-top: 1px solid var(--accent); padding-top: 12px; }
    .card h3 { margin: 0 0 6px; font-size: 16px; font-family: ui-monospace, Menlo, Consolas, monospace; font-weight: 500; }
    .card p, .note { color: var(--muted); }
    pre { background: var(--raise); border: 1px solid var(--line); padding: 16px; overflow: auto; max-width: 100%; font-size: 13px; line-height: 1.5; }
    .panel { background: var(--raise); border: 1px solid var(--line); border-top: 2px solid var(--accent); padding: 16px; }
    label { display: block; margin: 12px 0 6px; color: var(--muted); font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
    select, textarea, button { width: 100%; background: var(--bg); color: var(--text); border: 1px solid var(--line); padding: 10px; font: 14px/1.45 ui-monospace, Menlo, Consolas, monospace; }
    button { width: auto; min-height: 44px; padding: 12px 18px; background: var(--accent); color: white; border: 0; cursor: pointer; margin-top: 12px; }
    button:disabled { opacity: 0.55; cursor: wait; }
    #status { min-height: 1.2em; color: var(--muted); font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
    #output { white-space: pre-wrap; word-break: break-word; margin: 12px 0 0; }
    footer { display: flex; justify-content: space-between; gap: 12px; padding: 36px 0 48px; color: var(--muted); font-size: 14px; border-top: 1px solid var(--line); margin-top: 36px; }
    @media (max-width: 800px) {
      .grid { grid-template-columns: 1fr; }
      header { align-items: flex-start; flex-direction: column; }
      footer { flex-direction: column; }
    }
  </style>
</head>
<body>
  <header>
    <div class="mark">PLUGKIT</div>
    <nav>
      <a href="#playground">Playground</a>
      <a href="#quickstart">Quickstart</a>
      <a href="/manifest">Manifest</a>
      <a href="https://github.com/benslamahassen/plugkit">GitHub</a>
    </nav>
  </header>
  <main>
    <div class="hero">
      <div class="kicker">MCP servers on Workers</div>
      <h1>Typed tools, a real protocol, one deploy.</h1>
      <p class="lede">plugkit is a TypeScript framework for building, testing, and deploying MCP servers on Cloudflare Workers. You define a tool with a zod schema and a handler. plugkit serves streamable HTTP, checks auth, applies rate limits, and writes structured logs.</p>
      <div class="endpoint">
        <span class="pill">https://plugkit.codebyben.dev/mcp</span>
        <span class="pill">read-only</span>
      </div>
      <div class="actions">
        <a class="button" href="#playground">Try the tools</a>
        <a href="https://github.com/benslamahassen/plugkit">Read the source</a>
      </div>
    </div>
    <section id="playground">
      <h2>Live tools</h2>
      <p class="note">These three tools run in this Worker. <code>classify_issue</code> is a keyword heuristic, not a model. <code>fetch_markdown</code> only retrieves public http(s) documents on ports 80 and 443. Calls are rate limited per address.</p>
      <div class="panel">
        <div id="status">Connecting…</div>
        <label for="tool">tool</label>
        <select id="tool"></select>
        <label for="args">arguments</label>
        <textarea id="args" rows="8" spellcheck="false">{}</textarea>
        <button id="run" type="button">Run</button>
        <pre id="output"></pre>
      </div>
    </section>
    <section>
      <h2>What the framework does</h2>
      <div class="grid">
        <article class="card">
          <h3>01 Define</h3>
          <p>zod input and output schemas, annotations, scopes, and a per-tool rate limit. Invalid schemas fail when the plugin is created.</p>
        </article>
        <article class="card">
          <h3>02 Serve</h3>
          <p>Streamable HTTP on one route: initialize, tools, resources, prompts. JSON or a single SSE event. API keys or a verified OAuth bearer token.</p>
        </article>
        <article class="card">
          <h3>03 Prove</h3>
          <p>A test harness calls a tool directly or speaks MCP. Contract checks cover negotiation, unknown tools, batches, and local origin rejection.</p>
        </article>
      </div>
    </section>
    <section id="quickstart">
      <h2>Quickstart</h2>
      <pre><code>import { createMcpHandler, definePlugin, defineTool } from "@plugkit/core";
import { z } from "zod";

const echo = defineTool({
  name: "echo",
  description: "Return the message you were given.",
  input: z.object({ message: z.string().min(1).max(500) }),
  output: z.object({ message: z.string() }),
  annotations: { readOnlyHint: true },
  async handler({ input }) {
    return { message: input.message };
  },
});

const plugin = definePlugin({ name: "echo", version: "0.1.0", tools: [echo] });
export default createMcpHandler(plugin);</code></pre>
      <p class="note">Clone the repository, run <code>pnpm install</code>, then <code>pnpm --filter @plugkit/demo dev</code>. The same endpoint shape is what this page calls.</p>
    </section>
    <section>
      <h2>Examples in this repo</h2>
      <div class="grid">
        <article class="card">
          <h3>github-triage</h3>
          <p>Rules for priority and labels, plus a read-only GitHub client. It does not comment on issues. The public demo exposes only the offline classifier.</p>
        </article>
        <article class="card">
          <h3>url-markdown</h3>
          <p>Fetches a public page and converts a slice of HTML to markdown. Private addresses, credentials, odd ports, and non-public DNS answers are refused.</p>
        </article>
        <article class="card">
          <h3>notes</h3>
          <p>KV-backed notes. <code>notes.read</code> lists and fetches. <code>notes.write</code> creates and deletes. API keys come from the environment, not the source tree.</p>
        </article>
      </div>
    </section>
  </main>
  <footer>
    <a href="https://codebyben.dev">codebyben.dev</a>
    <a href="https://github.com/benslamahassen/plugkit">github.com/benslamahassen/plugkit</a>
  </footer>
  <script src="/playground.js" type="module"></script>
</body>
</html>`;
}

export const PLAYGROUND_SCRIPT = `const status = document.querySelector("#status");
const tool = document.querySelector("#tool");
const args = document.querySelector("#args");
const run = document.querySelector("#run");
const output = document.querySelector("#output");

const examples = {
  classify_issue: {
    title: "Login crashes when the session expires",
    body: "Steps to reproduce:\\n1. Open the app\\nExpected a message. Actual a stack trace.",
  },
  outline_markdown: { markdown: "# plugkit\\n\\n## Transport\\n\\n## Tools" },
  fetch_markdown: { url: "https://example.com/" },
};

function show(message) {
  status.textContent = message;
}

async function rpc(id, method, params, protocol) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (protocol) headers["mcp-protocol-version"] = protocol;
  const message = { jsonrpc: "2.0", method };
  if (id !== null && id !== undefined) message.id = id;
  if (params !== undefined) message.params = params;
  const started = performance.now();
  const response = await fetch("/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify(message),
  });
  const text = await response.text();
  let payload = null;
  if (text) {
    const type = response.headers.get("content-type") || "";
    if (type.includes("text/event-stream")) {
      const line = text.split("\\n").find((entry) => entry.startsWith("data: "));
      payload = line ? JSON.parse(line.slice(6)) : null;
    } else {
      payload = JSON.parse(text);
    }
  }
  return { status: response.status, payload, ms: Math.round(performance.now() - started) };
}

let protocol = "";
try {
  const init = await rpc(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "plugkit-playground", version: "0.1.0" },
  });
  protocol = (init.payload && init.payload.result && init.payload.result.protocolVersion) || "2025-06-18";
  await rpc(null, "notifications/initialized", undefined, protocol);
  const listed = await rpc(2, "tools/list", {}, protocol);
  const tools = (listed.payload && listed.payload.result && listed.payload.result.tools) || [];
  for (const entry of tools) {
    const option = document.createElement("option");
    option.value = entry.name;
    option.textContent = entry.name + " — " + entry.description;
    tool.append(option);
  }
  fill();
  show(tools.length + " tools ready");
} catch (error) {
  show(error instanceof Error ? error.message : "Could not reach /mcp");
}

tool.addEventListener("change", fill);
run.addEventListener("click", async () => {
  run.disabled = true;
  output.textContent = "";
  try {
    const argumentsValue = JSON.parse(args.value || "{}");
    const result = await rpc(3, "tools/call", { name: tool.value, arguments: argumentsValue }, protocol);
    const retry = result.status === 429 ? " Rate limit exceeded." : "";
    show("HTTP " + result.status + " in " + result.ms + "ms." + retry);
    output.textContent = JSON.stringify(result.payload, null, 2);
  } catch (error) {
    show(error instanceof Error ? error.message : "Request failed");
  } finally {
    run.disabled = false;
  }
});

function fill() {
  const example = examples[tool.value];
  args.value = JSON.stringify(example || {}, null, 2);
}
`;

export function renderMessage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; background: #0c0b10; color: #f3efe6; font: 17px/1.5 ui-sans-serif, system-ui, sans-serif; }
    main { width: min(720px, calc(100% - 32px)); margin: 64px auto; }
    a { color: #7C5CFF; }
    h1 { font-family: Palatino, Georgia, serif; font-weight: 500; }
  </style>
</head>
<body>
  <main>
    <h1>${title}</h1>
    <p>${body}</p>
    <p><a href="/">Back to plugkit</a></p>
  </main>
</body>
</html>`;
}
