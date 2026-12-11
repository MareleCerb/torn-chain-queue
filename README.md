# torn-chain-queue

Chain Queue: a companion userscript to CAT Script v3 for Torn faction wars and normal chains. It shows a shared, real-time chain queue on the faction page and the chain view, during wars and outside wars. The Cloudflare Worker holds all the rules; the userscript reads the page and draws the panel.

## Docs

- `docs/SPEC.md`: full feature spec, rules, selectors, messages
- `docs/ROADMAP.md`: status, Step 0 results, next steps
- `CLAUDE.md`: working notes for Claude sessions

## Install (members)

Open this link with Tampermonkey (desktop) or add it in Torn PDA's userscripts:
https://raw.githubusercontent.com/MareleCerb/torn-chain-queue/main/userscript/chain-queue.user.js

Needs CAT Script v3 with your API key set. Go to your faction page or chain view and click Accept.

## Current stage: v0.9.5 done, Step 6 (first live war) next

- v0.9.5: Copy queue is the last button of the queue section. Full control can force War or Chain mode in Settings (Auto / War / Chain).
- v0.9.4: phone layout, drag handle, reorder animation.
- v0.9.2 and v0.9.3: the script stops when the page is not in view; the faction page never freezes.

## Files

- `userscript/chain-queue.user.js`: the member script (consent, login, live link, readers, queue panel, alerts, Settings, Copy queue, Who's on, phone layout).
- `worker/src/index.js`: router (`/ping`, `/config`, `/login`, `/stream`, `/poll`, `/send`).
- `worker/src/room.js`: war room, one SQLite Durable Object per faction.
- `worker/src/rules.js`: every queue rule as pure functions. Tests in `worker/test/` (`npm test`).
- `worker/src/config.js`: selectors, timings, colors, flags, sent to scripts as data.
- `userscript/step0-test.user.js`: Step 0 transport test (kept for reference; its `/echo` and `/ws` routes are gone).
- `test-e2e/`: browser tests of the userscript on saved Torn pages (see its README).

## Deploy

Cloudflare Workers Builds deploys on every push to `main`, using `wrangler.toml` at the repo root.

## Torn rules

Works only while the Chain Queue page is in view: tab away and it stops completely (no reading, no sending, no alerts). Not checked or approved by Torn staff, use at your own risk.

Reads only the page being viewed, never clicks, never sends requests to torn.com. Every hit is a human click.
