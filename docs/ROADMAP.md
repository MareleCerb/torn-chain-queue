# Chain Queue: Roadmap and status

Last update: 2026-12-05

## Step 0: connection test (DONE)

Worker: https://torn-chain-queue.marelecerb.workers.dev (Cloudflare Workers Builds, auto-deploys on push to `main`, config in `wrangler.toml` at repo root).

| Test | Chrome + Tampermonkey | Torn PDA |
| --- | --- | --- |
| A. page `fetch` | Blocked (Failed to fetch) | Blocked |
| B. page WebSocket | Blocked | Blocked |
| C. `GM_xmlhttpRequest` | Works | Works |
| D. `PDA_httpGet` | n/a | Works |
| E. `GM_xmlhttpRequest` streaming (SSE, `responseType: "stream"`) | Works, events arrive live | Fails (0 events) |

Conclusions:
- torn.com's page security blocks direct connections (fetch and WebSocket). CAT works around the same block with an extension bridge.
- **Transport decision:**
  - Desktop (Tampermonkey): live push via SSE over `GM_xmlhttpRequest` stream. One open connection per member, reconnect every few minutes.
  - Torn PDA: long-polling via `GM_xmlhttpRequest` (or `PDA_httpGet`): each request waits up to ~25 s for a change.
  - Sending (script to worker): plain `GM_xmlhttpRequest` POST on both.
- Never use short polling (every 2 s): 20 members would burn the Cloudflare free plan (100,000 requests/day for Workers, 100,000/day for Durable Objects) in under 3 hours.
- Build a transport layer with one interface (`connect`, `send`, `onState`) and two implementations (stream, long-poll), chosen by a capability check at startup.

## Step 1: worker core (NEXT)

- [ ] Router: `/login`, `/stream`, `/poll`, `/send`, `/config`. CORS for `https://www.torn.com`.
- [ ] War room: one SQLite-backed Durable Object per war (free plan only allows SQLite-backed DOs). Holds queue, merges reports, broadcasts state to open streams, answers long-polls when state changes.
- [ ] Rules module: pure functions, unit tested (vitest). Join via call, + join, un-call 5 s grace, outside toggle, steal (owner stays first, thief keeps own spots), loss, AFK after 2 missed turns, auto-switch to Outside on hosp/travel, bonus slot assignment from CAT claim, slot display math, alert phases (1:10, 0:30).
- [ ] Config module: selectors, timings, slot rules, colors, flags served as JSON.
- [ ] Wrangler: add the Durable Object binding + `new_sqlite_classes` migration.
- [ ] Temporary dev auth (static test token) until Step 2.

## Step 2: auth

- [ ] Consent screen + ToS table (see SPEC.md).
- [ ] Worker `/login`: one Torn API call (`user` faction/profile, Public key), 24 h token (HMAC signed, secret in Cloudflare env).
- [ ] Faction settings in a per-faction DO: Chain watcher grants by position and by name.
- [ ] Never log or store the key.

## Step 3: readers

- [ ] MutationObserver readers for calls, chain box, enemy statuses, kill feed, Recent attacks, termed flag.
- [ ] Send only changes. Selectors come from worker config.
- [ ] Test against the saved pages first (ask the user for them if needed).

## Step 4: panel

- [ ] Mount above `.faction-war` on `#/war/rank` (re-attach on SPA re-renders, as the Step 0 script does).
- [ ] Cards, card styles, empty slots, + slot, Queue full, Outside needed, collapse header.
- [ ] Chain watcher controls (drag reorder, target dropdown, remove), Settings screen for Leader/Co-leader.

## Step 5: alerts

- [ ] Flicker at 1:10 + sound (default on, per-member mute), red panel at 0:30.

## Step 6: live termed war

- [ ] Whole faction, one Chain watcher on standby. Collect feedback.

## To confirm in game

- `--` rows in Recent attacks are failed attacks.
- A hit resets the chain timer to about 5:00.
