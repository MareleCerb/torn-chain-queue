# torn-chain-queue

Chain Queue: a companion userscript to CAT Script v3 for Torn termed wars. It shows a shared, real-time chain queue above the war player list. The Cloudflare Worker holds all the rules; the userscript reads the page and draws the panel.

## Docs

- `docs/SPEC.md`: full feature spec, rules, selectors, messages
- `docs/ROADMAP.md`: status, Step 0 results, next steps
- `CLAUDE.md`: working notes for Claude sessions

## Current stage: Step 0 done, Step 1 (worker core) next

- `worker/src/index.js`: echo-only test worker. Endpoints: `/ping`, `/echo` (POST), `/ws` (WebSocket). No storage, no Torn API, no secrets.
- `userscript/step0-test.user.js`: tests which transport works from torn.com (page fetch, WebSocket, GM_xmlhttpRequest, Torn PDA). Makes zero requests to torn.com.

## Deploy

Cloudflare Workers Builds deploys on every push to `main`, using `wrangler.toml` at the repo root.

## Torn rules

Reads only the page being viewed, never clicks, never sends requests to torn.com. Every hit is a human click.
