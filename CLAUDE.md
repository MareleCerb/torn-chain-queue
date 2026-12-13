# Chain Queue: notes for Claude

Read `docs/SPEC.md` (what we build) and `docs/ROADMAP.md` (status and next step) before working.

## Project

Companion userscript to CAT Script v3 for Torn faction wars and normal chains (war mode and peace mode, switched on their own; the code calls peace `chain`), plus a Cloudflare Worker that holds all the logic. Never call it a tool for one kind of war: it is for every war. Owner plays Torn (faction Ethereal Blade, ID 50424).

## Layout

- `worker/src/index.js`: Cloudflare Worker router. Auto-deploys on push to `main` (Workers Builds). Live at https://torn-chain-queue.marelecerb.workers.dev
- `worker/src/room.js`: `WarRoom` Durable Object (SQLite, one per faction). `rules.js`: pure game logic. `config.js`: data sent to scripts. Tests: `worker/test/` (`npm test`).
- `wrangler.toml`: at repo root, worker name `torn-chain-queue` (must match the Cloudflare worker name).
- `test-e2e/`: browser test of the userscript (fake Torn page, fake CAT key, local worker) and `fixtures/` (trimmed saved Torn pages, also used by `worker/test/readers.test.js`). See its README. Run it after every userscript change.
- `userscript/`: Tampermonkey / Torn PDA scripts. `chain-queue.user.js` is the member script. Installed from the raw GitHub URL, auto-update via `@updateURL`. Bump `@version` on every change.

## Non-negotiable rules

1. Torn scripting rules: read only the page being viewed, zero requests to torn.com, never click or automate game actions, never refresh pages.
   Torn's rule is "a page you have loaded manually and are currently viewing". So the script is dead when the tab is hidden or the window is not focused, and (v1.0) whenever its panel is closed, which it is on every page load: no reading, no sending, no link, no timer (`VIEWING` in the userscript). Closed, it only keeps its closed bar in place (`shell`). Any new read, request or timer must go through `alive()`. Never weaken this.
   No sound (v1.0, owner decision): CAT already beeps.
2. No remote code: the worker sends data and config, never JavaScript.
3. Worker URL is hardcoded and validated in the script (`https://*.workers.dev` only).
4. API keys: only with explicit consent, Public level, never stored or logged.
5. Transport: SSE stream over `GM_xmlhttpRequest` on desktop, long-polling on Torn PDA. No short polling (Cloudflare free plan limits).
6. Keep game logic in the worker's pure Rules module, with unit tests.

## Writing style for this owner

No em dashes anywhere (code comments and docs included). Simple words, short sentences.

The owner does not code. Make technical choices yourself and state them in one line. Only ask about how the tool behaves for players, in plain words. Check the "Owner decisions" table in SPEC.md before asking anything: never ask a question it already answers.

## Verifying

- `npx -y wrangler@4 deploy --dry-run --outdir /tmp/wout` before pushing worker changes.
- After changes to how scripts send or listen: run `test-e2e/budget.cjs` (requests per hour against the free plan) and `test-e2e/stress.cjs` (restart, network drop, long war). See `test-e2e/README.md`.
- After pushing, check the Cloudflare build with `gh api repos/MareleCerb/torn-chain-queue/commits/<sha>/check-runs`.
- Never commit `package-lock.json` (gitignored). Workers Builds runs `npm ci` with its own npm version and fails on a lock file made elsewhere.
- The build log is only in the Cloudflare dashboard. The owner's built-in browser is signed in there.
