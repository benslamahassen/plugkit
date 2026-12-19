import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const decode = (value) => Buffer.from(value, "base64").toString("utf8");

const banned = [
  { id: "private-key", pattern: /BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY/ },
  { id: "cloud-key", pattern: /AKIA(?!IOSFODNN7EXAMPLE)[0-9A-Z]{16}/ },
  { id: "github-token", pattern: /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/ },
  {
    id: "personal-name",
    pattern: new RegExp(`\\b${decode("SGFzc2Vu")}\\b|${decode("QmVuIFNsYW1h")}`),
  },
  {
    id: "personal-account-host",
    pattern: new RegExp(decode("YmVuc2xhbWFoYXNzZW41LWNsb3VkZmxhcmUud29ya2Vycy5kZXY=")),
  },
  {
    id: "personal-github-login",
    pattern: new RegExp(
      `github\\.com/${decode("YmVuc2xhbWFoYXNzZW4=")}\\b|/${decode("YmVuc2xhbWFoYXNzZW4=")}/`,
    ),
  },
  {
    id: "employer-history",
    pattern: new RegExp(
      `\\b${decode("R0FMRVJJQQ==")}\\b|\\b${decode("dHJpdmFnbw==")}\\b|${decode("RMO8c3NlbGRvcmY=")}|${decode("RHVzc2VsZG9yZg==")}`,
    ),
  },
];

const skip = new Set([
  ".git",
  "node_modules",
  "dist",
  ".astro",
  ".wrangler",
  "coverage",
  "out",
  "__pycache__",
]);
const hits = [];

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path);
    else if (
      name !== "privacy-check.mjs" &&
      stat.size < 1_500_000 &&
      !/\.(png|jpe?g|webp|zip|wasm|woff2?|ico)$/i.test(name)
    ) {
      const text = readFileSync(path, "utf8");
      for (const rule of banned) {
        if (rule.pattern.test(text)) hits.push(`${rule.id} ${path}`);
      }
    }
  }
}

walk(".");
if (hits.length) {
  console.error("privacy check failed");
  for (const hit of hits) console.error(hit);
  process.exit(1);
}
console.log("privacy check ok");
