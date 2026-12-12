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

## Current stage: v0.9.8, Step 6 (first live war) in progress

- v0.9.8: CAT sync fix (a card used for a hit on someone else no longer loses its CAT call); Chain mode renamed Peace; war has two styles, Push (ATK ASAP, the default when a war starts) and Hold (ATK 1:00), switched by Full control and Chain watchers; three or more open slots in a row show as one card; the panel keeps its height while paused; Clear queue sits next to Who's on and Settings; the keep-in-view line under them is gone.

- v0.9.7: every CAT call has a card; a hit removes the hitter's card; cards on hospital targets wait at the spot where the target is out, with open slots in front; "Outside hit needed" button; "Add player to queue by name" sits in the first open slot; Clear queue moved to admin Settings; name box fix on phones.
- v0.9.6: Torn rules check. Terms fixed (Data storage is Persistent, outside services listed), the CAT key places are built into the script, old Step 0 test script removed. Everyone is asked to accept the terms again.
- v0.9.5: Copy queue is the last button of the queue section. Full control can force War or Chain mode in Settings (Auto / War / Chain).
- v0.9.4: phone layout, drag handle, reorder animation.
- v0.9.2 and v0.9.3: the script stops when the page is not in view; the faction page never freezes.

## Files

- `userscript/chain-queue.user.js`: the member script (consent, login, live link, readers, queue panel, alerts, Settings, Copy queue, Who's on, phone layout).
- `worker/src/index.js`: router (`/ping`, `/config`, `/login`, `/stream`, `/poll`, `/send`).
- `worker/src/room.js`: war room, one SQLite Durable Object per faction.
- `worker/src/rules.js`: every queue rule as pure functions. Tests in `worker/test/` (`npm test`).
- `worker/src/config.js`: selectors, timings, colors, flags, sent to scripts as data.
- `test-e2e/`: browser tests of the userscript on saved Torn pages (see its README).

## Deploy

Cloudflare Workers Builds deploys on every push to `main`, using `wrangler.toml` at the repo root.

## Torn rules

Works only while the Chain Queue page is in view: tab away and it stops completely (no reading, no sending, no alerts). Not checked or approved by Torn staff, use at your own risk.

Reads only the page being viewed, never clicks, never sends requests to torn.com. Every hit is a human click.

### Torn API ToS

| Field | Value |
| --- | --- |
| Data storage | Persistent. Full control and Chain watcher names: until a leader removes them. Queue, hits, CAT calls, enemy statuses: deleted after 12 h with no chain activity. Name, player ID, position: 24 h after each login, then deleted the next time the faction uses Chain Queue. On the device: settings, 24 h login, faction member names |
| Data sharing | Faction: page facts go to faction members using Chain Queue. Full control and Chain watchers see who has the panel open; Full control also sees who used it in the last 24 h. Server run by Hashul [4514625], on Cloudflare |
| Purpose of use | Competitive advantage: chain coordination for faction chains and wars |
| Key storage and sharing | Not stored, not shared. Reuses your CAT key: sent to the Chain Queue server once a day for one Torn API call (name, faction, position), then dropped |
| Key access level | Public (user: profile) |
| Outside services | torn-chain-queue.marelecerb.workers.dev (Cloudflare): CAT key once a day, chain and war facts from your page, live link (stream on PC, long-polling on Torn PDA), only while the page is in view |
