#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

echo "The public demo does not use KV or D1."
echo "apps/demo/wrangler.jsonc binds a Workers Rate Limiting namespace."
echo "namespace_id 87421001 is an integer you choose. It must be unique in the account."
echo "Change it before the first deploy if that integer is already in use."
echo
echo "This script creates the KV namespace for the notes example."
echo "Wrangler must already be logged in (wrangler login)."
echo

pnpm --filter @plugkit/example-notes exec wrangler kv namespace create NOTES_KV
echo
pnpm --filter @plugkit/example-notes exec wrangler kv namespace create NOTES_KV --preview

cat <<'EOF'

Add the printed ids to packages/examples/notes/wrangler.jsonc.
Do not commit an id from an account you do not control.

  "kv_namespaces": [
    { "binding": "NOTES_KV", "id": "<production id>", "preview_id": "<preview id>" }
  ]

Then set the notes API keys, which are not stored in the repo:

  pnpm --filter @plugkit/example-notes exec wrangler secret put API_KEYS

The value is a JSON array: [{"name":"writer","key":"<at least 16 chars>","scopes":["notes.read","notes.write"]}]

The GitHub triage example is separate. A token is optional and is sent only to api.github.com:

  pnpm --filter @plugkit/example-github-triage exec wrangler secret put GITHUB_TOKEN
EOF
