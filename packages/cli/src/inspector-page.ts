export function inspectorPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>plugkit inspector</title>
  <style>
    :root { color-scheme: dark; --bg:#0c0b10; --raise:#16141c; --line:#2c2936; --text:#f3efe6; --muted:#9b97a6; --accent:#7C5CFF; }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.5 ui-sans-serif, system-ui, sans-serif; }
    header, main { width: min(960px, calc(100% - 32px)); margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: baseline; padding: 28px 0 12px; }
    .mark { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; letter-spacing: 0.14em; font-size: 13px; }
    h1 { font-family: Palatino, "Iowan Old Style", Georgia, serif; font-weight: 500; font-size: 40px; margin: 0 0 8px; }
    p { color: var(--muted); }
    .panel { background: var(--raise); border: 1px solid var(--line); border-top: 2px solid var(--accent); padding: 16px; }
    label { display: block; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; color: var(--muted); margin: 12px 0 6px; }
    select, textarea, button { width: 100%; background: #0c0b10; color: var(--text); border: 1px solid var(--line); border-radius: 0; padding: 10px; font: 14px/1.4 ui-monospace, Menlo, Consolas, monospace; }
    button { width: auto; background: var(--accent); color: white; border: 0; cursor: pointer; margin-top: 12px; }
    button:disabled { opacity: 0.6; cursor: wait; }
    pre { white-space: pre-wrap; word-break: break-word; margin: 12px 0 0; }
    a { color: var(--accent); }
  </style>
</head>
<body>
  <header>
    <div class="mark">PLUGKIT INSPECTOR</div>
    <a href="https://github.com/benslamahassen/plugkit">repo</a>
  </header>
  <main>
    <h1>Call a tool.</h1>
    <p id="target"></p>
    <div class="panel">
      <label for="tool">tool</label>
      <select id="tool"></select>
      <label for="args">arguments</label>
      <textarea id="args" rows="8">{}</textarea>
      <button id="run" type="button">Run</button>
      <pre id="out"></pre>
    </div>
  </main>
  <script src="/inspector.js" type="module"></script>
</body>
</html>`;
}

export const INSPECTOR_SCRIPT = `const target = document.querySelector("#target");
const tool = document.querySelector("#tool");
const args = document.querySelector("#args");
const run = document.querySelector("#run");
const out = document.querySelector("#out");
target.textContent = "Proxied to the server passed on the command line. This page cannot choose a different host.";

async function rpc(message) {
  const response = await fetch("/rpc", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify(message),
  });
  const text = await response.text();
  if (!text) return { status: response.status, payload: null };
  const type = response.headers.get("content-type") || "";
  const payload = type.includes("text/event-stream")
    ? JSON.parse((text.split("\\n").find((line) => line.startsWith("data: ")) || "data: {}").slice(6))
    : JSON.parse(text);
  return { status: response.status, payload };
}

await rpc({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "plugkit-inspector", version: "0.1.0" } },
});
await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
const listed = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
const tools = (listed.payload && listed.payload.result && listed.payload.result.tools) || [];
for (const entry of tools) {
  const option = document.createElement("option");
  option.value = entry.name;
  option.textContent = entry.name;
  tool.append(option);
}
run.addEventListener("click", async () => {
  run.disabled = true;
  out.textContent = "";
  try {
    const argumentsValue = JSON.parse(args.value || "{}");
    const result = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: tool.value, arguments: argumentsValue },
    });
    out.textContent = JSON.stringify(result.payload, null, 2);
  } catch (error) {
    out.textContent = error instanceof Error ? error.message : "Request failed";
  } finally {
    run.disabled = false;
  }
});
`;
