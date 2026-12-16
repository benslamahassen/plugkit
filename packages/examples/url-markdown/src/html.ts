export interface HtmlMarkdown {
  title: string;
  markdown: string;
}

const SKIP = new Set([
  "script",
  "style",
  "noscript",
  "iframe",
  "object",
  "embed",
  "svg",
  "canvas",
  "template",
]);

export function htmlToMarkdown(
  html: string,
  maxChars = 100_000,
): HtmlMarkdown & { truncated: boolean } {
  const bounded = html.slice(0, 500_000);
  const title = decode(textContent(matchTag(bounded, "title")))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  const stripped = stripBlocks(stripBlocks(bounded, new Set(["head"])), SKIP);
  const markdown = render(stripped).trim();
  const truncated = markdown.length > maxChars || html.length > 500_000;
  return {
    title: title || firstHeading(markdown),
    markdown: truncated ? `${markdown.slice(0, maxChars)}\n\n[truncated]` : markdown,
    truncated,
  };
}

export function outlineMarkdown(markdown: string): { depth: number; text: string }[] {
  const headings: { depth: number; text: string }[] = [];
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (line.trim().startsWith("```")) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = /^(#{1,6})\s+(\S.*)$/.exec(line.trim());
    const marks = match?.[1];
    const text = match?.[2];
    if (!marks || !text) continue;
    headings.push({ depth: marks.length, text: text.trim().slice(0, 200) });
    if (headings.length >= 200) break;
  }
  return headings;
}

function render(html: string): string {
  let out = "";
  let listKind: "ul" | "ol" | null = null;
  let olIndex = 0;
  let inPre = false;
  for (const token of tokenize(html)) {
    if (token.kind === "text") {
      out += inPre ? decode(token.value) : decode(token.value).replace(/\s+/g, " ");
      continue;
    }
    const name = token.name;
    if (token.kind === "close") {
      if (name === "pre") {
        inPre = false;
        out += "\n```\n\n";
      } else if (name === "code" && !inPre) out += "`";
      else if (name === "a" && token.pendingHref) out += `](${token.pendingHref})`;
      else if (name === "strong" || name === "b") out += "**";
      else if (name === "em" || name === "i") out += "*";
      else if (name === "li") out += "\n";
      else if (name === "ul" || name === "ol") {
        listKind = null;
        out += "\n";
      }
      continue;
    }
    if (name === "br" || name === "hr") {
      out += "\n";
      continue;
    }
    if (/^h[1-6]$/.test(name)) {
      out += `\n\n${"#".repeat(Number(name.slice(1)))} `;
      continue;
    }
    if (
      name === "p" ||
      name === "div" ||
      name === "section" ||
      name === "tr" ||
      name === "blockquote"
    ) {
      out += "\n\n";
      continue;
    }
    if (name === "ul" || name === "ol") {
      listKind = name;
      olIndex = 0;
      out += "\n";
      continue;
    }
    if (name === "li") {
      olIndex += 1;
      out += listKind === "ol" ? `${olIndex}. ` : "- ";
      continue;
    }
    if (name === "pre") {
      inPre = true;
      out += "\n\n```\n";
      continue;
    }
    if (name === "code" && !inPre) {
      out += "`";
      continue;
    }
    if (name === "a" && safeHref(token.attrs.href)) {
      out += "[";
      continue;
    }
    if (name === "strong" || name === "b") out += "**";
    if (name === "em" || name === "i") out += "*";
    if (name === "img") {
      const alt = decode(token.attrs.alt ?? "")
        .replace(/\s+/g, " ")
        .trim();
      if (alt) out += alt;
    }
  }
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
}

interface Token {
  kind: "text" | "open" | "close" | "self";
  name: string;
  value: string;
  attrs: { href?: string; alt?: string };
  pendingHref?: string;
}

function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < html.length) {
    if (html.startsWith("<!--", index)) {
      const end = html.indexOf("-->", index + 4);
      index = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html[index] !== "<") {
      const next = html.indexOf("<", index);
      const value = html.slice(index, next === -1 ? html.length : next);
      if (value) tokens.push({ kind: "text", name: "", value, attrs: {} });
      index = next === -1 ? html.length : next;
      continue;
    }
    const end = html.indexOf(">", index + 1);
    if (end === -1) {
      tokens.push({ kind: "text", name: "", value: html.slice(index), attrs: {} });
      break;
    }
    const raw = html.slice(index + 1, end).trim();
    index = end + 1;
    const parsed = parseTag(raw);
    if (parsed) tokens.push(parsed);
  }
  attachHrefs(tokens);
  return tokens;
}

function parseTag(raw: string): Token | null {
  const closing = raw.startsWith("/");
  const body = closing ? raw.slice(1) : raw.replace(/\/$/, "");
  const name = /^([a-zA-Z0-9]+)/.exec(body)?.[1]?.toLowerCase();
  if (!name) return null;
  const self = !closing && (raw.endsWith("/") || name === "br" || name === "hr" || name === "img");
  return {
    kind: closing ? "close" : self ? "self" : "open",
    name,
    value: "",
    attrs: attributes(body),
  };
}

function attributes(body: string): { href?: string; alt?: string } {
  const attrs: { href?: string; alt?: string } = {};
  const pattern = /\b(href|alt)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  for (const match of body.matchAll(pattern)) {
    const key = match[1]?.toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    if (key === "href" || key === "alt") attrs[key] = value;
  }
  return attrs;
}

function attachHrefs(tokens: Token[]): void {
  const stack: Token[] = [];
  for (const token of tokens) {
    if (token.kind === "open" && token.name === "a") stack.push(token);
    if (token.kind === "close" && token.name === "a") {
      const open = stack.pop();
      token.pendingHref = safeHref(open?.attrs.href) ?? undefined;
    }
  }
}

function safeHref(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 2_000) return null;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith("?")
  ) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:")
      return url.href;
  } catch {
    return null;
  }
  return null;
}

function stripBlocks(html: string, names: Set<string>): string {
  let out = "";
  let index = 0;
  while (index < html.length) {
    if (html[index] !== "<") {
      const next = html.indexOf("<", index);
      out += html.slice(index, next === -1 ? html.length : next);
      index = next === -1 ? html.length : next;
      continue;
    }
    const end = html.indexOf(">", index + 1);
    if (end === -1) {
      out += html.slice(index);
      break;
    }
    const raw = html.slice(index + 1, end).trim();
    const name = /^\/?([a-zA-Z0-9]+)/.exec(raw)?.[1]?.toLowerCase();
    const closing = raw.startsWith("/");
    if (name && names.has(name) && !closing) {
      const closer = `</${name}`;
      const rest = html.slice(end + 1).toLowerCase();
      const at = rest.indexOf(closer);
      if (at === -1) break;
      const closeEnd = html.indexOf(">", end + 1 + at);
      index = closeEnd === -1 ? html.length : closeEnd + 1;
      continue;
    }
    out += html.slice(index, end + 1);
    index = end + 1;
  }
  return out;
}

function matchTag(html: string, name: string): string {
  const lower = html.toLowerCase();
  const open = lower.indexOf(`<${name}`);
  if (open === -1) return "";
  const start = html.indexOf(">", open);
  if (start === -1) return "";
  const close = lower.indexOf(`</${name}`, start);
  if (close === -1) return "";
  return html.slice(start + 1, close);
}

function textContent(value: string): string {
  return value.replace(/<[^>]*>/g, "");
}

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, body: string) => {
    const named: Record<string, string> = {
      amp: "&",
      lt: "<",
      gt: ">",
      quot: '"',
      apos: "'",
      nbsp: " ",
    };
    if (body.startsWith("#x") || body.startsWith("#X"))
      return safeCode(Number.parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return safeCode(Number.parseInt(body.slice(1), 10));
    return named[body.toLowerCase()] ?? entity;
  });
}

function safeCode(code: number): string {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return "\uFFFD";
  if (code < 32 && code !== 9 && code !== 10 && code !== 13) return "";
  return String.fromCodePoint(code);
}

function firstHeading(markdown: string): string {
  const match = /^#{1,6}\s+(\S.*)$/m.exec(markdown);
  return match?.[1]?.trim().slice(0, 200) ?? "";
}
