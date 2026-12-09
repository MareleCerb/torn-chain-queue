# Chain Queue: Spec

Companion userscript to CAT Script v3 (Torn faction war tool by JESUUS [2353554]) for **faction wars and normal chains**. Adds one panel, "Chain Queue", that tells every faction member who takes the next chain hit and on which target. Goal: hold the chain cheaply, one hit each time the chain timer reaches 1:00.

Two modes, switched on their own (v0.8.0):
- **War mode**: a war is on. Panel above the war player list (`#/war/rank`) and on the chain view. CAT calls, enemy targets, hospital check, CAT bonus claims.
- **Chain mode**: no war. Panel on the chain view only (`#/war/chain`). Every card is Outside, joined with "+ Take a spot". Bonus numbers come from Torn's bonus list.

Full build plan doc (Claude Doc): https://claude.ai/artifact/T1nDu9ZKp7ymzzu7uHUPte

## Core idea

- Each slot = one chain hit, tied to its chain number (slot #218 = the 218th hit).
- The queue moves forward on real hits (chain count goes up), never on people. It cannot get stuck.
- The worker is the brain (all rules). The userscript is a thin client: reads the page, sends observations, draws the state it receives.

## Joining and leaving

| Action | Result |
| --- | --- |
| Member clicks Call in CAT | Added at the end with that target. Target in hospital: hospital check (below) |
| Anyone clicks the + slot | Added at the end with Outside selected. Members already queued can hold several spots |
| Member un-calls in CAT | Card stays with an empty target for 10 seconds. New call within 10 s keeps the spot, otherwise removed |
| Member clicks Outside on their own card | That card's target switches to Outside |
| Member claims a bonus with CAT's [claim] link | The matching bonus slot is assigned to them |

CAT allows only one active call per member, so Call gives at most one spot. Extra spots come from +.

Hospital check (claims only): a member who calls a target in hospital joins at the end like everyone. Each turn is about 4 min (turn of card i = time until the timer reaches 1:00, plus 4 min per card before it). If the target is still in hospital when that turn comes, the next ready player who joins goes ahead of the card, again and again, until its turn comes after the target is out. Not enough players behind it: the card stays last. The card shows "hospitalized, out in 12:30". A card moved by hand (arrows, drag) stays where it was put. Waiting cards keep their own order.

## Modes (v0.8.0)

- The worker decides the mode for the whole faction, so every member sees the same queue.
- War signal: CAT shows its war parts only during a war. Any of `warSignals` on a member's page (Torn's war list `.faction-war`, CAT's bonus row, war status bar, Call buttons, enemy rows) = war on. The script says so (`war { on: true }`) and refreshes it every 3 min (`warRefreshSeconds`) while the page shows it.
- No war: a page with the chain box and none of the war parts for 10 s says `war { on: false }` (at most once a minute, only while the worker is in war mode). The worker goes back to chain mode only if nobody said "war is on" for 10 min (`warOffSeconds`), so one odd page (CAT slow or missing) cannot end a war.
- War starts while a chain queue exists: the queue stays as is. CAT calls add cards behind it.
- War ends: cards keep the order players saw. Enemy targets become Outside. CAT bonus pins, calls, enemy statuses and page warnings are dropped.
- New room or after the 12 h wipe: chain mode.
- Header shows the mode: "⚔️ War" or "⛓️ Chain".

| | War mode | Chain mode |
| --- | --- | --- |
| Panel on | Player list view + chain view | Chain view only |
| Join | CAT Call + Take a spot | Take a spot |
| Targets | Enemies or Outside | Always Outside (no target picker) |
| Hospital check, enemy tags | Yes | No |
| Bonus cards | CAT [claim] pins the number to the claimer | The card on a bonus number (`bonusHits`: 10, 25, 50, 100, 250, 500, 1000...) gets the bonus style. No claim, no pin |
| Hit detection | Chain count + CAT kill feed + Recent attacks | Chain count + Recent attacks |
| Alerts, roles, Settings | Same | Same |

## Copy queue (v0.8.0)

- Button under the cards, for everyone.
- Copies one line: every queued card in order, name and chain number: `Hashul (#413), Sk8trix (#414), KiwiGuy26 (#415)`.
- The member pastes and sends it in faction chat by hand. Chain Queue never writes in the chat and never sends anything there.
- If the device refuses to copy (some Torn PDA versions), the line shows selected in a box to copy by hand.

## Who's on (v0.8.0)

- Full control and Chain watchers only. Own section under the queue, "Who's on (N)", with show/hide (saved per member).
- "On" = has the faction war or chain view open with Chain Queue live. A member stays listed 90 s after their link drops (`presenceGraceSeconds`), so Torn PDA's long-poll gaps do not flicker.
- A new member coming on is pushed to Full control and Chain watchers right away. A member leaving shows on the next update.
- Counted in the worker's memory only (no storage writes).

## Order and control

- First come, first served. No cap, nobody is ever blocked.
- Leader and Co-leader: full control, and the only ones who open Settings.
- Full control by name: Leader/Co-leader (and anyone with Full control) can give any player the same powers as a Leader, Settings included. Hashul has it by default in Ethereal Blade, as if a leader had added him, so a leader can remove him.
- Chain watchers: same queue powers (reorder, add, remove, change any card's target via dropdown of enemy members + Outside), no Settings.
- Settings: Full control and Chain watchers, both by player name (comma separated). Position groups are no longer used. Sound test buttons (Test beep, Test alarm) that play on that device, even when muted. Server usage today (see "Free plan budget").

## Timing per slot

| Chain timer | What happens |
| --- | --- |
| 1:10 | Next card flickers for everyone. Its owner hears a beep every 10 s until the hit or 0:30. "Outside hit needed": everyone hears the beep |
| 1:00 | Slot owner starts the attack |
| 0:30 | No hit detected: whole panel flashes red (even collapsed) and everyone hears one alarm. Beeps stop. Anyone hits now |

Sound is on by default. Each member mutes with the speaker button in the panel header (saved for that member only). Browsers keep sound locked until the first tap on the page: Accept counts, and any tap or key on Torn unlocks it. While locked, the header shows "tap to enable sound". The flicker and the red flash work without sound.

A hit seems to reset the timer to about 5:00 (to confirm in game), so a slot lasts about 4 minutes.

## Reaction engine

| Event | Reaction |
| --- | --- |
| Slot owner hits | Slot done, queue moves up |
| Someone else hits (steal or no look) | Slot done. Owner stays first. Hitter keeps their own later spots. Card shows "taken by X" |
| Owner loses the fight (Recent attacks row with `--` and negative respect, to confirm) | Card shows "Lost vs target" |
| Owner misses a turn (someone else hits after the timer passed 1:00) | No skip. Stays first, keeps flickering |
| Owner misses 2 turns | Card fades, AFK tag. Chain watchers see a remove hint |
| Called target goes to hospital or travels later | Card keeps its place and its target, with a warning tag ("hospitalized, out in 12:30", "target abroad", "target traveling", "target in jail") |
| Member calls a target in hospital | Hospital check (see Joining and leaving) |
| Member calls a target abroad, traveling or in jail | Card keeps the target, with a warning tag. A Chain watcher can change it |
| Next slot has nobody ready | "Outside hit needed" card that anyone can take |

## Panel display

- War mode: above `.faction-war` on `#/war/rank` and above "Recent attacks" on `#/war/chain`, in every war. Chain mode: chain view only. Click the header to collapse/expand, like CAT's Filter and Kill feed sections.
- Fewer than 10 queued: show `min(max(queued + 2, 5), 10)` cards, the rest as empty slots.
- 10 or more queued: show every card + a "Queue full" card. Past 10, no per-slot time estimates, just watch the timer.
- The + button stays visible when the queue is full. Nobody is ever blocked.
- Settings button (Leader, Co-leader, Full control) at the top, right under the header.
- Top line: chain count, timer (counts down locally between updates), next bonus (and its claimer in war mode).
- Each card: chain number, owner (yours in gold, "(you)"), target (profile link) or Outside, badges, time estimate.
- Members: on their own cards, "Outside" (when on an enemy) and remove. Nothing on other cards.
- Leader, Full control and Chain watchers: on every card, a target dropdown (Outside + enemies, unavailable ones marked), up/down arrows, remove. Drag and drop on desktop. "Add to queue" by player name, "Clear queue".
- Remove and Clear need a second tap within 3 s (no browser pop-ups).
- The panel waits to redraw while someone uses a dropdown, types, or drags, then redraws right after.

## Owner decisions (2026-12-05, do not ask again)

| Topic | Decision |
| --- | --- |
| When shown | Every war. Collapsible header |
| Login | One Accept click on first launch (consent + ToS table). After that it is invisible. No other auth, no dev auth |
| Steal vs missed turn | Someone else hits before 1:00: steal (no penalty). After 1:00: missed turn for the owner |
| + when full | Stays visible |
| Unknown hitter | If no report names the hitter within 6 s, it counts as the owner's hit |
| Auto-switch | Replaced 2026-12-05 evening: see "Target busy" below |
| Delete after the war | Queue and hits wiped after 12 h with no reports, or when a leader/watcher clears it |
| Un-call (replaces 5 s) | 10 s to call a new target, then the card is dropped |
| Hospital claim | Card goes last. Still in hospital at that turn: later ready players go ahead of it until the turn fits. Queue too short: stays last, tag with time left |
| Target busy (replaces auto-switch) | No switch to Outside anymore, no SWITCHED tag. Card keeps its target and place with a warning tag (hospital with time left, abroad, traveling, jail) |
| Chain watchers | By name only. Position checkboxes removed |
| Connection details | Hidden from players ("Connected as", "in queue", "Reading") |
| Footer | "Chain Queue Script vX.X built by Hashul [4514625] @ The Great Stag" |
| Sound test | Test beep and Test alarm buttons in Settings |
| Delete own card | Any member can delete their own cards. Leader/Co-leader/Chain watchers can delete any card |
| Bonus slot target | Follows the claimer's current CAT call target (Outside when no call), until someone sets it by hand |
| Torn PDA wait | Long-poll waits 50 s per request (`pollWaitSeconds` in config if it ever needs lowering) |
| Before Accept | The script sends nothing at all. "Not now" leaves a one-line "Chain Queue is off" with a Turn on button |
| Chain view | The panel shows on the chain view too, above "Recent attacks" |
| Full control | Leaders can give Leader powers (Settings included) to players by name. Hashul [4514625] is in that list by default in faction 50424 (`defaultFullControl` in config), until a leader saves Settings without him |
| Danger colors | "Lost vs target" and the chain-at-risk flash stay red, the only color outside The Great Stag palette |
| Flicker at 1:10 | Everyone sees the next card flicker. Only its owner hears the beep |
| Beep at 1:10 | Repeats every 10 s until the hit lands or 0:30 (`beepRepeatSeconds` in config) |
| Sound at 0:30 | One alarm for everyone who has not muted |
| Nobody queued at 1:10 | "Outside hit needed": everyone hears the repeating beep |
| Server usage (2026-12-06) | Leaders see today's Cloudflare usage in Settings: three bars (server requests, queue room requests, storage writes) against the free plan, one bar per hour, and the pace for the day |
| Page warning (2026-12-06) | When a member's page is missing a part Chain Queue reads, Leaders and Chain watchers see "Chain Queue can't read: ..." with who saw it. Members do not see it |
| Daily limit (2026-12-06) | If the free plan runs out, every panel says so and shows when it comes back (00:00 UTC, in the member's own time) |
| Every war (2026-12-09) | The script is for every kind of war. Docs and code never single out one kind |
| Chain mode (2026-12-09) | Outside a war the script runs on the chain view, Outside hits only. Hold mode: one hit each time the timer reaches 1:00 (no push mode: pushing needs no queue) |
| Auto mode switch (2026-12-09) | The script detects a war by itself and switches. No setting |
| Bonus in chain mode (2026-12-09) | Whoever's card lands on a bonus number gets the bonus style. No claim |
| Who's on (2026-12-09) | Own section, can be hidden. Full control and Chain watchers only |
| Copy queue (2026-12-09) | One line, names and hit numbers only. Button for everyone. Copy only: no writing in the chat, no auto-send (Torn rules) |
| Roles in chain mode (2026-12-09) | Same roles as in wars |
| Mode switch details (2026-12-09) | War starts: queue stays. War ends: enemy targets become Outside, order kept. Mode label in the header |
| Shifts (2026-12-09) | Idea on hold: members sign up for time blocks. Not built |
| Chain goal (2026-12-09) | Not wanted |

## Card styles

| State | Style |
| --- | --- |
| Normal | Graphite Deep card, Ash border |
| Your turn | Next card flickers (gold glow, `yourTurn` colors), for everyone. Keeps flickering after a missed turn |
| Bonus hit | Gold border, Bronze Ash background |
| Target busy (hospital, abroad, traveling, jail) | Dust Gold dashed border + warning tag (`targetBusy`) |
| Taken by someone else | Grey, "taken by X" |
| Lost fight | Red outline, "Lost vs target" |
| AFK | Faded, AFK badge |
| Chain at risk | Whole panel flashes red (`atRisk` color) |

## Security and auth

- First launch: consent screen with ToS table. "Chain Queue will reuse your CAT API key to check your faction and position. Never stored."
- Script reads the key CAT saved in localStorage, sends it once to the worker. Worker calls the Torn API (Public level), gets faction + position, returns a 24 h session token, drops the key.
- Without consent, the script does nothing. A member only sees and edits their own faction's queue.

ToS table:

| Field | Value |
| --- | --- |
| Data storage | Temporary: queue and hit history deleted after 12 h with no chain activity |
| Data sharing | Faction: visible to faction members using Chain Queue |
| Purpose of use | Competitive advantage: chain coordination for faction chains and wars |
| Key storage and sharing | Not stored, not shared. Used once a day to verify faction and position |
| Key access level | Public |

## Hard rules (Torn scripting rules + our own)

1. Read only the page the member is viewing. Never load or scrape other pages.
2. Zero requests to torn.com. Only the worker calls the official API (one call per member per day).
3. Never click, never open attacks, never refresh. Every hit is a human click.
4. The worker sends data and config only, never code. No eval, no remote JS.
5. The worker URL is hardcoded and validated (must be `https://*.workers.dev`), so a bad URL can never become a relative request to torn.com.

## Data sources (selectors, checked on saved pages 2026-12-05)

These live in worker config so a CAT layout change is fixed without a reinstall.
Saved pages: player list view (`#/war/rank`) and chain view (`#/war/chain`), both during a war. Trimmed copies are in `test-e2e/fixtures/`. No page was saved outside a war yet: chain mode assumes the chain view has the same chain box and Recent attacks. To check when a no-war page is saved (fix in config, no reinstall).

| Data | Selector | Example | Where |
| --- | --- | --- | --- |
| Panel anchor | `.faction-war` (insert our panel before it) | | Player list view |
| Panel anchor, chain view | `.chain-attacks-title` (insert our panel before it) | | Chain view |
| Chain count | `.chain-box-center-stat` | 398 | Both views |
| Chain timer | `.chain-box-timeleft` | 04:35 | Both views |
| Next bonus / claim | `#cat-bonus-claim-row` | Next bonus (500): unclaimed [claim] | Both views |
| All faction calls | `.call-button[data-call-state]` | `other:RoelerNL:<callId>:online`, `my:Hashul:<callId>:`, `none:locked` | Player list view |
| Called target | `data-cached-member-id`, `data-cached-member-name` on the call button | 4436707, OynxVale | Player list view |
| Enemy row | `li.enemy[data-cat-uid][data-cat-status]` | 4299724, offline | Player list view |
| Enemy status | class of `.status` in the row: `okay`, `hospital`, `traveling`, `abroad`, `jail`, `federal` (the text shows a countdown or a country, so we read the class) | `hospital` shows 00:18:45 | Player list view |
| Our members | `li.your`, name in `.honor-text:not(.honor-text-svg)` | Hashul | Player list view |
| War status bar (CAT) | `#cat-war-status-bar` (presence only) | | Player list view |
| War signal | any of `warSignals`: `.faction-war`, `#cat-bonus-claim-row`, `#cat-war-status-bar`, `.call-button[data-call-state]`, `li.enemy[data-cat-uid]` | | Both views |
| Kill feed (CAT users only) | `.cat-kf-line` with `.cat-kf-tag`, `.cat-kf-thief`, `.cat-kf-victim`, `.cat-kf-target`, time in `.cat-kf-ago[data-ts]` (ms) | STOLEN, Sk8trix | Both views |
| Recent attacks | `.chain-attacks-list li`: `.attack-number` (`#217` or `--`), `.left-player` (hitter, faction in the `step=profile&ID=` link), `.right-player` (target), `.respect .value`, `.time` (`33 s`, `3 m`), `.link a` (attack log, used as the row key) | #217 KiwiGuy26 to AdvanceEPIC +4.05 | Chain view only |

Hit detection layers (merged by the worker, deduplicated by chain number):
1. Chain count goes up: slot done (always visible).
2. CAT kill feed: who hit (CAT users).
3. Recent attacks: who hit (everyone) + failed attacks (`--` rows, negative respect in the saved page). Only when someone has the chain view open.

## Readers (member script)

- One MutationObserver on the page (nodes, text, and the `data-call-state`, `class`, `data-cat-status` attributes). Each burst of changes is read once, 250 ms later.
- Readers start only after Accept, once the live link is up. They run on every war view (rank and chain).
- `chain`: sent when the count, bonus or claimer changes, or the timer drifts 3 s or more from the expected countdown. A bonus claimer shown as "you" is sent as the member's own name.
- `calls`: full list, sent only when it changes. Never sent when the page has no Call buttons (chain view), so a member on the chain view cannot wipe the queue.
- `targets`: only the enemies whose status changed. Never sent without an enemy list.
- `hit` from the kill feed: only lines with a CAT time in the last 60 s, and only when the hitter is one of our members (names from `li.your`, CAT callers and the member's own name, remembered between views).
- `hit` from Recent attacks: only rows whose hitter's faction is ours. Numbered rows down to 2 below the chain count. `--` rows with negative respect from the last 90 s are sent as `result: "lost"`.
- Every message is sent once per member. Full picture resent after each reconnect and every 10 min.
- The connection and reader details ("Connected as ...", "Reading: chain 398, 5 calls, 20 enemies, ...") are kept in a hidden block in the panel (`#cq-debug`) for the tests. Players do not see them.
- Page facts (`chain`, `calls`, `targets`, `hit`) wait a random 0 to 2 s, then go out only if the last state's `seen` says the worker does not have them yet (see "Free plan budget").
- Full picture resent after a new connection: each desktop stream (every 10 min), the first long-poll after an error. Not after every long-poll.
- Page health: on each view the script checks the parts it should find (war mode, rank: chain box, Call buttons, enemy list, our members, bonus row, war status bar; war mode, chain: chain box, bonus row, Recent attacks once the chain is past 10; chain mode, chain: chain box, Recent attacks). A part missing for 10 s (`healthStableSeconds`) is reported once (`health` message). A member whose page has a part the worker flagged clears it right away (at most once a minute). Flagging only happens when a member's own page changes.
- Hospital rows also send `outIn` (seconds left, from the countdown text). Sent again only when the status changes or the countdown jumps 30 s or more (revive, new hit).
- War signal: read on every page change (`war`, see "Modes"). Shown in the hidden status line ("war on page").
- Chain mode: page health checks only the chain box and Recent attacks on the chain view. No checks on the player list view.

## Free plan budget (v0.7.0, checked again for v0.8.0)

Cloudflare free plan, per day, reset at 00:00 UTC: 100,000 worker requests, 100,000 Durable Object requests, 100,000 storage rows written. Over a limit, calls fail until the reset.

Measured with the budget test (`test-e2e/budget.cjs`): 20 members (10 desktop, 10 Torn PDA), one busy war hour (15 hits, 60 enemy status changes, 30 call changes).

| Version | Requests per busy war hour | Busy hours before the daily cap |
| --- | --- | --- |
| v0.6.0 | about 27,800 | 3.6 |
| v0.7.0 | about 3,000 | 33 (a full day of busy war fits) |
| v0.8.0 | about 3,100 (war refresh adds a few sends) | 32 |

Chain mode (v0.8.0, `SIM_MODE=chain`): 20 members on the chain view, 15 hits per hour (holding the chain). About 1,600 requests per hour, about 38,000 for a full day of chain holding. A 24 h chain fits with room to spare.

How v0.7.0 keeps it low:
- Torn PDA resends the full page picture only on a new connection, not after every long-poll (that caused a loop: each resend changed the state, which ended every poll, which caused more resends).
- Page facts (chain box, calls, enemy statuses, hits) wait a random 0 to 2 s (`shareJitterMs`), then each member sends only what the worker does not know yet. Every state carries `seen`, a short summary of what the worker knows. Usually one or two members send each change instead of twenty. A member still sends only when its own page changed, so two members with different pages never bounce.
- Hit reports carry the key of the line they came from (kill feed line, attack log link). The worker drops repeats.
- The room saves only real changes (a save of only `lastActivity` waits 10 min) and sets its alarm only when the time changes (each `setAlarm` is a billed write).
- Each Torn PDA member costs much more than a desktop member: every state change ends their long-poll.

The room counts its own usage per UTC day (in memory, saved every 30 s or 25 counts). `/config` and `/ping` are not counted (no faction attached), so the real number is a little higher. Each kv save is counted as 2 rows (row + key index).

## Look

- Colors: The Great Stag palette (Obsidian, Carbon, Graphite, Ash neutrals; Bone and Mist text; Gold accent used sparingly). Full list in `CONFIG.palette`.
- Footer on the panel: "Chain Queue Script vX.X built by Hashul [4514625] @ The Great Stag". Name and ID link to https://www.torn.com/profiles.php?XID=4514625, "The Great Stag" links to https://www.thegreatstag.com/.

## Endpoints (worker)

| Route | Who | What |
| --- | --- | --- |
| `GET /ping` | anyone | health check |
| `GET /config` | anyone | config JSON (selectors, timings, colors, flags) |
| `POST /login` | script | `{ key }` from CAT. One Torn API call, returns `{ token, role, player, faction }`. Key dropped |
| `GET /stream` | desktop | SSE: `event: config` first, then `event: state` on every change. Ends after 10 min, reconnect |
| `GET /poll?since=<version>` | Torn PDA | waits up to 50 s, returns the new `state` or `{ type: "idle" }` |
| `POST /send` | script | one message (below). Answers `{ ok, version }` or `{ ok: false, error }` |

Free plan used up: the worker answers `429 { ok: false, error: "daily_limit" }` (Cloudflare's own page says "error code: 1027"). The script shows the daily limit message and asks again every 5 minutes.

All but `/ping` and `/config` need `Authorization: Bearer <token>`.
Scripts send `chain` only when the count or bonus changes, or the timer drifts 3 s or more (the worker counts down on its own).

## Messages

Script to worker: `hello`, `war`, `calls`, `chain`, `targets`, `hit`, `join`, `setTarget`, `leave`, `admin`, `settings`, `health`.

| Type | Fields |
| --- | --- |
| `war` | `on` (true: the page shows a war; false: it shows the chain box and no war parts). The worker decides the mode |
| `calls` | `calls: [{ callId, caller, targetId, targetName }]` (every call on the page) |
| `chain` | `count, timer` (seconds), `nextBonus, claimer` |
| `targets` | `targets: [{ id, status, name, outIn }]` (name optional, used for the leaders' target dropdown; `outIn` = seconds left in hospital) |
| `hit` | `n` (chain number or null), `hitter, target, result` (`"hit"` or `"lost"`), `key` (the kill feed line or attack log link it came from; repeats are dropped) |
| `health` | `view` (`"rank"` or `"chain"`), `missing` (page parts not found: `chain`, `calls`, `enemies`, `members`, `bonus`, `warBar`, `attacks`) |
| `join` | none (Outside by default) |
| `setTarget` | `slotId, target` (`"outside"` or `{ id, name }`) |
| `leave` | `slotId` (own card, or any card for admins) |
| `admin` | `action`: `reorder` (slotId, toIndex), `add` (owner, target), `remove` (slotId), `setTarget`, `clear` |
| `settings` | `grants: { positions: [], names: [...], leaders: [...] }` (`names` = Chain watchers, `leaders` = Full control, both by name; `positions` ignored). Leader/Co-leader/Full control only. Kept between wars |

Leaders also receive `settings: { grants, positions, names }` in every state (positions and names of members logged in to Chain Queue), for the Settings screen.
Leaders and Chain watchers also receive `enemies: [{ id, name, status, ok }]` (available first) for the target dropdown, and `health: [{ part, by, ago }]` (page parts some member could not read).
Leaders also receive `usage: { day, worker, durable, writes, hours[24], pacePerHour, endOfDay, resetAt, limits, prev }` for the Settings screen.
Everyone receives `seen: { calls, targets, hosp, hits, missing, mode, warAgo }`: what the worker already knows from the page (calls as one string, enemy statuses, hospital seconds left, newest hit keys, flagged page parts, the mode, seconds since a member last said "war is on").
Everyone receives `mode` (`"war"` or `"chain"`). In chain mode `chain.nextBonus` is the next number from `bonusHits` and `claimer` is null.
Leaders and Chain watchers also receive `online: [names]` for "Who's on". Enemies are not sent in chain mode.

CAT key location (from CAT's public code, 2026-12-05): page `localStorage`, `cat_api_key_script`, fallback `cat_torn_api_key`, plain text. Listed in config as `catKeyStorage`.
Worker to script: `config` (selectors, timings, slot rules, colors, flags), `state` (full queue), `error`.
Scripts never edit the queue directly; the worker decides and broadcasts one state. Duplicate reports are merged by callId and chain number.

Example state:

```json
{
  "type": "state",
  "mode": "war",
  "chain": { "count": 217, "timer": 64, "nextBonus": 250 },
  "alert": "getReady",
  "slots": [
    { "n": 218, "owner": "KiwiGuy26", "target": { "id": 4436707, "name": "OynxVale" }, "flags": [] },
    { "n": 219, "owner": "Hashul", "target": "outside", "flags": [] },
    { "n": 220, "owner": null, "target": null, "flags": ["empty"] }
  ],
  "you": { "role": "watcher" }
}
```

Cards carry `pinned: true` when they are a claimed bonus slot (fixed chain number, cannot be moved). Card flags: `bonus`, `targetBusy` (+ `targetStatus`, `targetOutIn` seconds), `taken` (+ `takenBy`), `lost` (+ `lostVs`), `afk`, `grace` (+ `graceMs`), `empty`, `outsideNeeded`. Cards carry `eta` (seconds) when fewer than 10 are queued, and `hospWait: true` while the hospital check holds them back. Roles: `leader` (Leader, Co-leader, Full control), `watcher`, `member`. The panel shows `leader` as "Full control".
