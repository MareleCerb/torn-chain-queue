# torn-chain-queue

Chain Queue: a companion userscript to CAT Script v3 for Torn faction wars and normal chains. It shows a shared, real-time chain queue on the faction page and the chain view, during wars and outside wars. The Cloudflare Worker holds all the rules; the userscript reads the page and draws the panel.

## Docs

- `docs/SPEC.md`: full feature spec, rules, selectors, messages
- `docs/ROADMAP.md`: status, Step 0 results, next steps
- `CLAUDE.md`: working notes for Claude sessions

## Install (members)

Open this link with Tampermonkey (desktop) or add it in Torn PDA's userscripts:
https://raw.githubusercontent.com/MareleCerb/torn-chain-queue/main/userscript/chain-queue.user.js

Needs CAT Script v3 with your API key set. Go to your faction page or chain view, open the Chain Queue bar and click Accept.

The panel starts closed on every page load. Closed, Chain Queue is off: it reads nothing and sends nothing. Open it to start it.

## Current stage: v1.0.0, ready for Torn staff review

- v1.0.0: first full release, after a live war (won). The panel starts closed and Chain Queue does nothing until a member opens it; closing it turns it off. Sound removed (CAT already beeps). Members have no settings left, so only Full control sees the Settings button. The version and Check for updates sit at the bottom of the panel. The header shows "X watching" (members with the panel open). Fixed: Auto mode stayed on War after the war ended (Torn's finished war box only says WINNER / LOSER).
- v0.9.8: CAT sync fix (a card used for a hit on someone else no longer loses its CAT call); Chain mode renamed Peace; war has two styles, Push (ATK ASAP, the default when a war starts) and Hold (ATK 1:00), switched by Full control and Chain watchers; three or more open slots in a row show as one card; the panel keeps its height while paused; Clear queue sits next to Who's on and Settings; the keep-in-view line under them is gone.

- v0.9.7: every CAT call has a card; a hit removes the hitter's card; cards on hospital targets wait at the spot where the target is out, with open slots in front; "Outside hit needed" button; "Add player to queue by name" sits in the first open slot; Clear queue moved to admin Settings; name box fix on phones.
- v0.9.6: Torn rules check. Terms fixed (Data storage is Persistent, outside services listed), the CAT key places are built into the script, old Step 0 test script removed. Everyone is asked to accept the terms again.
- v0.9.5: Copy queue is the last button of the queue section. Full control can force War or Chain mode in Settings (Auto / War / Chain).
- v0.9.4: phone layout, drag handle, reorder animation.
- v0.9.2 and v0.9.3: the script stops when the page is not in view; the faction page never freezes.

## Files

- `userscript/chain-queue.user.js`: the member script (consent, login, live link, readers, queue panel, alerts (flicker and red flash), Settings, Copy queue, Who's on, phone layout).
- `worker/src/index.js`: router (`/ping`, `/config`, `/login`, `/stream`, `/poll`, `/send`).
- `worker/src/room.js`: war room, one SQLite Durable Object per faction.
- `worker/src/rules.js`: every queue rule as pure functions. Tests in `worker/test/` (`npm test`).
- `worker/src/config.js`: selectors, timings, colors, flags, sent to scripts as data.
- `test-e2e/`: browser tests of the userscript on saved Torn pages (see its README).

## Deploy

Cloudflare Workers Builds deploys on every push to `main`, using `wrangler.toml` at the repo root.

## Torn rules

Works only while the member has the Chain Queue panel open and the page is in view. Closed panel, or tab away: it stops completely (no reading, no sending, no alerts). Approval from Torn staff is pending, use at your own risk.

Reads only the page being viewed, never clicks, never sends requests to torn.com. Every hit is a human click.

### Torn API ToS

| Field | Value |
| --- | --- |
| Data storage | Persistent. Full control and Chain watcher names: until a leader removes them. Queue, hits, CAT calls, enemy statuses: deleted after 12 h with no chain activity. Name, player ID, position: 24 h after each login, then deleted the next time the faction uses Chain Queue. On the device: answer to the terms, panel choices, 24 h login, faction member names |
| Data sharing | Faction: page facts go to faction members using Chain Queue. Everyone sees how many members have the panel open; Full control and Chain watchers see who; Full control also sees who used it in the last 24 h. Server run by Hashul [4514625], on Cloudflare |
| Purpose of use | Competitive advantage: chain coordination for faction chains and wars |
| Key storage and sharing | Not stored, not shared. Reuses your CAT key: sent to the Chain Queue server once a day for one Torn API call (name, faction, position), then dropped |
| Key access level | Public (user: profile) |
| Torn staff review | Approval pending |
| Outside services | torn-chain-queue.marelecerb.workers.dev (Cloudflare): CAT key once a day, chain and war facts from your page, live link (stream on PC, long-polling on Torn PDA), only while the panel is open and the page is in view |
