# Architecture

plugkit turns a list of typed tools into a stateless MCP server on a Cloudflare Worker.

## Request path

```mermaid
sequenceDiagram
  participant C as Client
  participant W as Worker
  participant A as Authenticator
  participant R as Rate limiter
  participant T as Tool
  C->>W: POST /mcp JSON-RPC
  W->>W: Origin, Accept, protocol, body cap
  W->>A: Bearer or API key
  A-->>W: Principal or 401
  W->>R: Global window, then the tool window
  R-->>W: Allow or 429
  W->>T: Validated input, AbortSignal
  T-->>W: Object or ToolContent
  W-->>C: JSON or one SSE event
```

`createMcpHandler` owns the protocol. A plugin owns tools, resources, prompts, and the default authenticator. The demo Worker sits in front of the handler and applies the account rate-limit binding to every route, including the HTML page.

## Protocol

Supported versions are `2024-11-05`, `2025-03-26`, and `2025-06-18`. The preferred version is `2025-06-18`. A missing `MCP-Protocol-Version` header is treated as `2025-03-26`. An unsupported header is 400.

POST carries one JSON-RPC object. A batch is 400 and code `-32600`. A notification, which has no id, returns 202 and an empty body. GET is 405. DELETE is 200. The response is JSON unless the client asks only for `text/event-stream`, in which case a 200 result is one SSE event.

`tools/list` pages at 50 tools. The cursor is a base64 offset, not a database key.

Tool names match `^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`. Input must be a JSON object schema. The handler rejects a result larger than 512 KB and a tool that runs longer than its timeout. The timeout defaults to 10 seconds and is clamped to 100–60000 ms. The signal is aborted when the timeout fires.

## Auth

| Mode      | Behavior                                                                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anonymous | Default. Principal id is `anonymous`.                                                                                                              |
| API key   | `Authorization: Bearer` or `X-Api-Key`. Keys come from `parseApiKeys` on a secret JSON array. Scopes are checked per tool. `*` grants every scope. |
| OAuth     | Resource server. `createJwtVerifier` fetches JWKS over HTTPS, caches it for 10 minutes, and checks `iss`, `aud`, `exp`, and `nbf`.                 |

401 responses for the OAuth mode include a `WWW-Authenticate` challenge whose `resource_metadata` points at the protected-resource document. plugkit does not implement the authorization-server endpoints. An issuer URL in the plugin config is metadata for the client, not a server plugkit runs.

Failed authentication uses one message. Configuration errors, such as a key shorter than 16 characters or a duplicate name, are logged and still returned as 401.

## Rate limits

A policy is `{ limit, windowMs }`. The window is fixed, not sliding.

The identity is the principal id when the caller authenticated as someone other than anonymous, and otherwise the client address. The address is `CF-Connecting-IP` when it matches `^[A-Za-z0-9:.]{1,64}$`. Anything else, including a missing header and `X-Forwarded-For`, shares the key `unknown`.

429 responses use JSON-RPC code `-32029` on the MCP route, plus `Retry-After` and `ratelimit-*` headers from the in-handler limiter. The Workers binding cannot report a remaining count, so the demo's outer gate only sends `Retry-After`.

`memoryRateLimiter` lives in the isolate. That is shared mutable state on purpose: a per-request map would not be a rate limit. It does not survive another isolate, and it is not request data leaking into a later user beyond the counter. `kvRateLimiter` writes a counter with a TTL of at least 60 seconds. Two concurrent requests can both read the same count and both succeed. Do not use it as a security boundary. The binding is the limit that holds across isolates, approximately, per location.

## Logging

`createLogger` writes one JSON object per line through `console.log`, `console.warn`, and `console.error`. Keys whose names look like authorization, cookie, api key, token, secret, or password are replaced with `[redacted]`. Tool arguments are not logged. A handler exception is logged with its message. The client receives `Internal error`.

## Manifest

`plugin.manifest()` returns the name, version, protocol versions, transport, auth type, and the tools with their JSON Schemas, annotations, rate limits, and required scopes. The demo publishes that document at `/manifest`.

## Examples

The GitHub client allows `https` only, sends a token only when the host is `api.github.com`, refuses redirects, and maps 401, 403, 404, and a drained rate-limit header onto `ToolError` without copying the response body. Classification is a keyword table. Security outranks outage, which outranks a generic bug. It does not call a model, and it does not comment on the issue.

The URL fetcher checks the parsed URL, then resolves A and AAAA through Cloudflare DNS-over-HTTPS, then checks every answer. A CNAME-only answer fails closed. Each redirect is a new check, up to two hops. HTML conversion is a scanner: `script`, `style`, and `head` are dropped, and `javascript:` links are dropped. It is not a browser.

Notes use the structural `KvNamespace` type, so tests pass an in-memory map and production passes the binding. Keys are `note:<uuid>`. List returns summaries. A reader key receives 403 on create and delete.

## Demo boundaries

`apps/demo` mounts `classify_issue`, `outline_markdown`, and `fetch_markdown`. Exposure is `public`, so a browser on another origin can call it. The page script is a module from `/playground.js` and writes results with `textContent`. The content security policy is `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'`.

Generated Worker types come from `wrangler types` into `apps/demo/src/env.d.ts`, which is gitignored. The entry file satisfies `ExportedHandler<Env>` from those types. Tests import `app.ts` so they do not need the generated file.

## What this does not do

- Resume a server-sent stream after the response ends.
- Remember `logging/setLevel` for the next request.
- Issue OAuth tokens or run Dynamic Client Registration.
- Guarantee a KV counter under concurrency.
- Fetch arbitrary ports, private networks, or caller-supplied headers.
