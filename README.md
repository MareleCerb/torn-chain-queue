# torn-chain-queue

Chain Queue: a companion userscript to CAT Script v3 for Torn termed wars. It shows a shared, real-time chain queue above the war player list. The Cloudflare Worker holds all the rules; the userscript reads the page and draws the panel.

## Docs

- `docs/SPEC.md`: full feature spec, rules, selectors, messages
- `docs/ROADMAP.md`: status, Step 0 results, next steps
- `CLAUDE.md`: working notes for Claude sessions

## Install (members)

Open this link with Tampermonkey (desktop) or add it in Torn PDA's userscripts:
https://raw.githubusercontent.com/MareleCerb/torn-chain-queue/main/userscript/chain-queue.user.js

Needs CAT Script v3 with your API key set. Go to your faction war page and click Accept.

## Current stage: Step 5 done (alerts), Step 6 (live termed war) next

- `userscript/chain-queue.user.js`: the member script (consent, login, live link, readers, queue panel, alerts, Settings).

- `worker/src/index.js`: router (`/ping`, `/config`, `/login`, `/stream`, `/poll`, `/send`).
- `worker/src/room.js`: war room, one SQLite Durable Object per faction.
- `worker/src/rules.js`: every queue rule as pure functions. Tests in `worker/test/` (`npm test`).
- `worker/src/config.js`: selectors, timings, colors, flags, sent to scripts as data.
- `userscript/step0-test.user.js`: Step 0 transport test (kept for reference; its `/echo` and `/ws` routes are gone).

## Deploy

Cloudflare Workers Builds deploys on every push to `main`, using `wrangler.toml` at the repo root.

## Torn rules

Reads only the page being viewed, never clicks, never sends requests to torn.com. Every hit is a human click.
