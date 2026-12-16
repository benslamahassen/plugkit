# Contributing

## Setup

Node 22 (`nvm use`) and pnpm 10.33.4. The root `packageManager` field pins the version.

```bash
pnpm install
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:coverage
pnpm --filter create-plugkit build
```

`pnpm typecheck` runs `wrangler types` for the demo before `tsc`. That needs the workspace install. It does not need a Cloudflare token.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/), two phrases at most. Example: `feat: add streamable HTTP handler`.

## Tests

Vitest covers the handler, auth, rate limits, the three examples, the scaffolder, the inspector, and the demo routes. Coverage thresholds are 80% statements, 75% functions, and 70% branches. A new tool should have a direct call and, when it speaks HTTP, a contract check through `@plugkit/testing`.

Do not add a test that needs a live GitHub token or a provisioned KV namespace. Inject `fetch` and use `memoryKv`.

## Workers

The demo config is `apps/demo/wrangler.jsonc`. Change a binding there, then rerun `pnpm --filter @plugkit/demo typecheck` so `env.d.ts` matches. Do not hand-write `Env`. Do not commit `env.d.ts`, `.dev.vars`, or a KV id.

`scripts/setup-resources.sh` creates the notes namespace and prints the id. Leave the id out of git unless you are deploying from an account this repository is supposed to document.

## Design notes worth keeping

- Tool errors that a model should see are `ToolError`. Everything else is a generic internal error.
- Do not log tool arguments or request bodies.
- Compare secrets with `timingSafeEqualString`.
- Client identity for limits comes from the authenticated principal or `CF-Connecting-IP`.
- A public plugin that fetches URLs has to go through the checks in `@plugkit/example-url-markdown`, or an equally strict replacement.
