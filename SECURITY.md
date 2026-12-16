# Security

## Reporting

Open a private report at [GitHub security advisories](https://github.com/benslamahassen/plugkit/security/advisories/new). Please include the route, the request shape with secrets removed, and what you expected the Worker to refuse.

## Model

plugkit is a library and one public demo.

The demo is intentionally unauthenticated. Its tools are read-only. `classify_issue` and `outline_markdown` do not leave the Worker. `fetch_markdown` requests a public http or https URL on port 80 or 443. That is a constrained open fetch: anyone who can call the endpoint can cause the Worker to download a public document, up to the rate limit and the 100 KB cap. It is not a proxy for private networks, custom headers, or credentials.

The GitHub and notes examples are not mounted on the demo. The GitHub client can send `GITHUB_TOKEN` and sends it only to `api.github.com`. Notes require an API key and a KV binding you add yourself.

## Controls

- API keys are hashed with SHA-256 and compared in constant time. The minimum length is 16 characters. Parse failures fail closed and are not returned to the client.
- JWT verification allows RS256 and ES256 only. `none` and HMAC are rejected. The JWKS URL must be https. An unknown `kid` fails closed when the set has more than one key.
- Request bodies are capped (1 MB by default on the MCP handler, 1 MB on the inspector proxy).
- Validation errors omit the submitted value.
- Unexpected exceptions omit the message. The log keeps it.
- Log fields whose names look like a secret are redacted. Tool arguments are not logged.
- Rate limit identity ignores `X-Forwarded-For`.
- Local MCP servers reject a foreign `Origin`, which is the DNS-rebinding control for a server on localhost. The public demo does not, because browsers are supposed to call it. It does not use credentialed CORS.
- The inspector binds `127.0.0.1`, ignores an upstream URL supplied by the page, forwards `Authorization` only when it is a single Bearer token, and rejects a foreign `Origin`.

## Known limits

- `memoryRateLimiter` is per isolate. A public deployment should also use the Workers Rate Limiting binding, as the demo does, or accept that the memory window resets when the isolate does.
- `kvRateLimiter` can allow extra requests when two writes race. It is not the control the demo uses.
- The rate limit binding is approximate per Cloudflare location.
- `fetch_markdown` resolves DNS and then fetches. A name can change records between those two steps. The fetch still runs at the Cloudflare edge, not on a private network, and the URL is checked again after each redirect. That does not remove the rebinding window.
- HTML conversion does not execute script. It also does not claim to be a complete HTML parser.
- `logging/setLevel` is not stored, so a client cannot turn off server logs.
- Trace sampling on the demo is 1. Logs can contain request metadata. They are not written to the repository.

## Secrets

No token, key, or account id belongs in source. `API_KEYS`, `GITHUB_TOKEN`, `CLOUDFLARE_API_TOKEN`, and `CLOUDFLARE_ACCOUNT_ID` are runtime or CI secrets. The deploy workflow skips when the Cloudflare secrets are absent.
