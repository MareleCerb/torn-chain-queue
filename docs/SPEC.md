# Chain Queue: Spec

Companion userscript to CAT Script v3 (Torn faction war tool by JESUUS [2353554]) for **faction wars and normal chains**. Adds one panel, "Chain Queue", that tells every faction member who takes the next chain hit and on which target. Goal: hold the chain cheaply, one hit each time the chain timer reaches 1:00.

Two modes, switched on their own (v0.8.0):
v1.0: the panel starts closed on every page load. Closed, Chain Queue is off (no reading, no sending, no link). Opening it starts it, closing it stops it. See "Hard rules" 1.

- **War mode**: a war is on. CAT calls, enemy targets, hospital check, CAT bonus claims.
- **Peace mode** (called Chain mode before v0.9.8; the code still says `chain`): no war. Every card is Outside, joined with "+ Take a spot". Bonus numbers come from Torn's bonus list.

War has two styles (v0.9.8), picked by Full control and Chain watchers:
- **Push (ATK ASAP)**, the default each time a war starts: every card hits as soon as its target is out of hospital. Cards on a target that is out show "ASAP". Cards on hospital targets come in the order their targets get out, at that time. Open slots show only the gaps: no target is out before the chain timer runs out (30 s spare, `pushMarginSeconds`), so an Outside hit is needed. One open slot per Outside hit at 1:00 (each buys about 4 min), until the next target is out. A card whose target is out flickers on its owner's screen until the hit. The red flash at 0:30 stays.
- **Hold (ATK 1:00)**: one hit each time the timer reaches 1:00, to save energy. Hospital order and alerts as below.
- Everyone sees which style is on, in the chain bar. Full control and Chain watchers switch it there. It stays through Clear queue.

The mode never changes where the panel shows (v0.9.1): faction page, player list view and chain view, always.

Full build plan doc (Claude Doc): https://claude.ai/artifact/T1nDu9ZKp7ymzzu7uHUPte

## Core idea

- Each slot = one chain hit, tied to its chain number (slot #218 = the 218th hit).
- The queue moves forward on real hits (chain count goes up), never on people. It cannot get stuck.
- The worker is the brain (all rules). The userscript is a thin client: reads the page, sends observations, draws the state it receives.

## Joining and leaving

| Action | Result |
| --- | --- |
| Member clicks Call in CAT | Added at the end with that target. Target in hospital: hospital order (below) |
| Anyone clicks the + slot | Added at the end with Outside selected. Members already queued can hold several spots |
| Member un-calls in CAT | Card stays with an empty target for 10 seconds. New call within 10 s keeps the spot, otherwise removed |
| Member clicks Outside on their own card | That card's target switches to Outside |
| Member claims a bonus with CAT's [claim] link | The matching bonus slot is assigned to them |

CAT allows only one active call per member, so Call gives at most one spot. Extra spots come from +.

Every CAT call has a card (v0.9.7). A call whose card is gone (removed with ✕, Clear queue, or lost by a bug) gets a new card at the back on the next update. One exception: CAT cancels a call when its target is hit, so a card that left with a hit on its called target gets no new card from that same call for 60 s (`usedCallMs`), while CAT drops it.
Fix v0.9.8 (cards missing in war, 2026-12-12): before, a card that left with any hit blocked its call for good. A member whose called target was traveling took their turn with an Outside hit: the call stayed in CAT, the card never came back. Now a hit on someone else never blocks the call, and a call still in CAT after 60 s gets its card back at the back.

Hospital order (v0.9.7, replaces the hospital check): a card whose target is in hospital waits for its spot, the first place whose turn comes after the target is out. Each turn is about 4 min (turn of card i = time until the timer reaches 1:00, plus 4 min per card before it). Ready cards fill the places in front of it, first come, first served. Not enough ready cards: open slots sit in front of it (the first one says "Outside hit needed: anyone can take it"). So cards on hospital targets end up ordered by when their target gets out. This holds for any card on a hospital target, also a target that goes to hospital after the call. A card moved by hand (arrows, drag) stays where it was put and moves up with the queue. No chain running: no waiting, first come, first served. The card shows "hospitalized, out in 12:30".

## Modes (v0.8.0, war signal v0.9.0)

- The worker decides the mode for the whole faction, so every member sees the same queue.
- War signal (v0.9.0): CAT shows its bonus row, Call buttons, enemy list and filter even with no war, so they say nothing (the saved page of 2026-12-09 proved it). War on = CAT's war bar says "War: on" (player list view), or Torn's own war box (`warBox`, both views) is on the page and is not "waiting" (declared, not started) and does not show WINNER / LOSER (over). The script takes the first part matching `warBoxStats` (the `waiting___` part or the `resultText___` WINNER / LOSER label) and checks its class against `warBoxIdle`; none found means a running war. The script says so (`war { on: true, sig: 2 }`) and refreshes it every 3 min (`warRefreshSeconds`) while the page shows it. A "war on" without `sig: 2` (scripts before v0.9.0) is ignored.
- Checked on real pages: "waiting" (2026-12-09) and a finished war (2026-12-13, `fixtures/postwar-rank.html`). A finished war box has no state class of its own, only the WINNER / LOSER text: v0.9.8 took it for a running war and Auto mode stayed on War. Fixed in the worker config (2026-12-13), which works for every script version. Still to confirm with a save made mid-war: a running war shows no WINNER / LOSER. A fix is a worker config change (`warBox`, `warBoxStats`, `warBoxIdle`, `warStatusOn`), no reinstall.
- No war: a page with the chain box and none of the war parts for 10 s says `war { on: false }` (at most once a minute, only while the worker is in war mode). The worker goes back to chain mode only if nobody said "war is on" for 10 min (`warOffSeconds`), so one odd page (CAT slow or missing) cannot end a war.
- War starts while a chain queue exists: the queue stays as is. CAT calls add cards behind it.
- War ends: cards keep the order players saw. Enemy targets become Outside. CAT bonus pins, calls, enemy statuses and page warnings are dropped.
- New room or after the 12 h wipe: chain mode.
- The mode is not shown to players (for them it is the same queue). Full control sees it in Settings: "Mode: War (detected automatically)" or "Normal chain, no war (detected automatically)".
- Force the mode (v0.9.5): Full control picks Auto, War or Chain in Settings (Leader, Co-leader and anyone with Full control by name). War or Chain switches right away for everyone and stays until someone picks Auto, through Clear queue and the 12 h wipe. While forced, pages cannot switch the mode and scripts send no war reports. Settings shows "(forced by Full control)". Forcing Chain during a war ends it the usual way (enemy targets become Outside). Back to Auto during a war: the usual 10 min rule decides if the war is still on.
- Chain mode wording: hits are just hits. "+ Take a spot", "Hit needed: anyone can take it", no "on Outside" on cards.

| | War mode | Chain mode |
| --- | --- | --- |
| Panel on | Faction page, player list view, chain view | Same |
| Join | CAT Call + Take a spot | Take a spot |
| Targets | Enemies or Outside | Always Outside (no target picker) |
| Hospital order, enemy tags | Yes | No |
| Bonus cards | CAT [claim] pins the number to the claimer | The card on a bonus number (`bonusHits`: 10, 25, 50, 100, 250, 500, 1000...) gets the bonus style. No claim, no pin |
| Hit detection | Chain count + CAT kill feed + Recent attacks | Chain count + Recent attacks |
| Alerts, roles, Settings | Same | Same |

## Copy queue (v0.8.0)

- Button under the cards, for everyone. Last button of the queue section (v0.9.5).
- Copies one line: every queued card in order, name and chain number: `Hashul (#413), Sk8trix (#414), KiwiGuy26 (#415)`.
- The member pastes and sends it in faction chat by hand. Chain Queue never writes in the chat and never sends anything there.
- If the device refuses to copy (some Torn PDA versions), the line shows selected in a box to copy by hand.

## Who's on (v0.8.0, v1.0)

- Everyone (v1.0): the header shows "X watching", the number of members with the panel open. Phones get it with the next queue change (a long-poll answers only a new state), PC right away. A count change alone only updates that number on a member's panel (no redraw of the cards).
- The names: Full control and Chain watchers only. "Who's on" and "Settings" are one toggle row right under the header (like CAT's kill feed switches): each one on or off. Both on: Who's on first, then Settings. Who's on is saved per member.
- "On" = has the Chain Queue panel open, with the page in view (v1.0: the script connects only then, so an open link means an open panel). A member stays listed 30 s after their link drops (`presenceGraceSeconds`; Torn PDA reopens in about 1 s).
- A member coming on is pushed right away. A member leaving is pushed once the grace is over (v0.9.0): after a link closes, the worker waits 3 s (a Torn PDA member reopens in that time), then checks again when the grace ends and tells everyone (the count) and Full control and Chain watchers (the names). Timers in memory only.
- Full control also sees "Used in the last 24 h": everyone who logged in during the last 24 h (a login lasts 24 h), with how long ago. Read from the sessions table, no extra writes.
- Counted in the worker's memory only (no storage writes). Cloudflare's own logs show requests, never names: the worker never logs names.

## Order and control

- First come, first served. No cap, nobody is ever blocked.
- Leader and Co-leader: full control, and the only ones with admin Settings.
- Full control by name: Leader/Co-leader (and anyone with Full control) can give any player the same powers as a Leader, Settings included. Hashul has it by default in Ethereal Blade, as if a leader had added him, so a leader can remove him.
- Chain watchers: same queue powers (reorder, add, remove, change any card's target via dropdown of enemy members + Outside), no admin Settings.
- Settings (v1.0): Full control only. Members and Chain watchers have no settings left, so they get no Settings button. Full control and Chain watchers by player name (comma separated), Save. Mode: Auto / War / Peace switch (v0.9.5). Server usage today (see "Free plan budget").
- Footer (v1.0, was in Settings), at the bottom of the panel for everyone: "Chain Queue Script vX.X [Check for updates]" and under it "built by Hashul [4514625] @ The Great Stag". Check for updates asks the worker for `latestScript` (one request) and shows "You have the latest version." or "Version X is out. Install the update" (link to the raw GitHub script; on Torn PDA: update it in PDA's userscript settings).

## Timing per slot

| Chain timer | What happens |
| --- | --- |
| 1:10 (`flickerAt`) | Next card flickers, for everyone ("Outside hit needed" too) |
| 1:00 | Slot owner starts the attack |
| 0:30 (`redFlashAt`) | No hit detected: whole panel flashes red. Anyone hits now |
| 0:00, or chain count 0 | Chain over. Standby: no timer, no estimates, no flicker, red flash stops. Cards stay for the next chain |

The two alert times are the same for everyone (v1.0, worker config). A closed panel is off, so it shows no alert.

The timer on the panel is Torn's own chain box timer, read from the page every second (v0.9.0), so it matches Torn to the second. Time estimates follow it. The worker's numbers are only a backup when the chain box is not on the page. Chain reports wait 0 to 2 s before they are sent (`shareJitterMs`): the timer is corrected for that wait before sending.

A hit seems to reset the timer to about 5:00 (to confirm in game), so a slot lasts about 4 minutes.

## Reaction engine

| Event | Reaction |
| --- | --- |
| Slot owner hits | Slot done, queue moves up |
| Someone else hits (steal or no look) | Slot done. Owner stays first. Card shows "taken by X". The hitter used their hit: their own card on that target leaves (v0.9.7, kill feed). Their cards on other targets stay |
| Owner loses the fight (Recent attacks row with `--` and negative respect, to confirm) | Card shows "Lost vs target" |
| Owner misses a turn (someone else hits after the timer passed 1:00) | No skip. Stays first, keeps flickering |
| Owner misses 2 turns | Card fades, AFK tag. Chain watchers see a remove hint |
| Called target goes to hospital later | Card keeps its target and waits for its spot (hospital order, v0.9.7), tag "hospitalized, out in 12:30" |
| Called target travels or goes to jail later | Card keeps its place and its target, with a warning tag ("target abroad", "target traveling", "target in jail") |
| Member calls a target in hospital | Hospital order (see Joining and leaving) |
| Member calls a target abroad, traveling or in jail | Card keeps the target, with a warning tag. A Chain watcher can change it |
| Next slot has nobody ready | "Outside hit needed" card that anyone can take ("Hit needed" outside a war) |
| Full control or a Chain watcher taps "Outside hit needed" (v0.9.7) | An "Outside hit needed: anyone can take it" card goes to #1, in front of everyone. The next hit, by anyone, takes it. It can be removed like any card ("Hit needed" outside a war) |

## Panel display

- Always shown, war or no war, in both modes (v0.9.1): above `.faction-war` on `#/war/rank`, above "Recent attacks" on `#/war/chain`, and under Torn's row of war and chain boxes on our own faction page when no view is open. Click the header to open or close it, like CAT's Filter and Kill feed sections.
- Starts closed on every page load (v1.0, never saved). Closed = off: the bar says "Off. Open to start" and the script only keeps the bar in its place when Torn redraws the page. Open: Chain Queue starts (consent first if needed). Header when open: "X queued" and "X watching".
- Look (v0.9.0): slim bars in the shape of CAT's FILTER and kill feed bars (small ▶ arrow, small uppercase title, count on the right, see-through dark gradient, thin border), in our gold instead of CAT's green.
- Light mode (v0.9.0): Torn in light mode (no `dark-mode` class on the page) gets a light panel and light card colors (`stylesLight` in config). It switches by itself.
- Fewer than 10 queued: show `min(max(queued + 2, 5), 10)` cards, the rest as empty slots.
- 10 or more queued: show every card + a "Queue full" card. Past 10, no per-slot time estimates, just watch the timer.
- The + button stays visible when the queue is full. Nobody is ever blocked.
- Toggle row (Who's on, Settings, Clear queue) at the top, right under the header. Full control and Chain watchers only; members have no row.
- Top line: chain count, timer (Torn's own timer), next bonus (and its claimer in war mode). No chain running: "No chain running. Spots are kept for the next chain."
- Bonus claimer: only one plain player name counts. CAT's words ("Wait" and the like) are not names (v0.9.0 fix of "claimed by Wait").
- Each card: chain number, owner (yours in gold, "(you)"), target (profile link) or Outside, badges, time estimate.
- Members: on their own cards, "Outside" (when on an enemy) and remove. Nothing on other cards.
- Leader, Full control and Chain watchers: on every card, a target dropdown (Outside + enemies, unavailable ones marked), up/down arrows, remove. Drag and drop on desktop.
- Add by name (v0.9.7): the button "Add player to queue by name" sits in the first open slot (the "Outside hit needed" one too), or in the + Take a spot card when no slot is open. The name box stays hidden until the button is pressed, then shows with two small buttons, "Add" and "Cancel".
- Next to + Take a spot (v0.9.7): "Outside hit needed" ("Hit needed" outside a war), for Full control and Chain watchers.
- Clear queue (v0.9.8): in the toggle row, right after Who's on and Settings (Full control only). Two taps.
- Open slots (v0.9.8): three or more in a row show as one card, "16 open slots, #60 to #75" (with "Outside hit needed" in front when it is the next hit). Two stay as two cards. A bonus number keeps its own card.
- Paused (v0.9.8): the panel keeps its height while it says "Paused", so the page does not move when the member tabs out and back.
- The "Keep this page in view" line under the toggle row is gone (v0.9.8). The consent screen and the Paused panel still say it.
- Remove and Clear need a second tap within 3 s (no browser pop-ups).
- Redraw (v0.9.4): text boxes and an open dropdown stay in place while the rest is redrawn around them. Only a drag holds the panel back; it redraws right after.

### Phones (v0.9.4)

- When: Torn PDA, or a device whose main input is a finger. One class on the panel: `cq-touch`. PC keeps its layout, drag and drop and hover labels.
- Card, closed: drag handle (Full control and Chain watchers), hit number, name and target, time estimate, chevron. The target goes under the name when both do not fit. Warning tags on a second line.
- Card, open (tap it): target dropdown on its own row (war mode), then Move up, Move down, Move to top, Remove. Members: Outside (war mode) and Remove, on their own cards only. Cards with no action do not open.
- One card open at a time. It stays open through live updates and moves, and closes if the card leaves the queue. Buttons that cannot be used are off but stay visible.
- Drag handle: press and drag. The others make room, the page scrolls near the top and bottom of the screen. One message on drop. Refused: the card goes back. Live updates wait during the drag. Leaving the page cancels it. No handle on empty slots, the + slot and claimed bonus cards.
- Buttons at least 44x44 px, text in boxes 16 px. Clear queue kept apart.
- No `title` anywhere (Android leaves hover labels stuck on the screen): `aria-label` instead.

### Reorder animation (v0.9.4)

- The order changes: cards slide to their new place (300 ms), for everyone. Cards joining or leaving do not slide.
- A card moved by hand glows gold for 1.2 s, for everyone (`lastMove`).
- Nothing on the first draw or after a pause. Reduced motion on the device: no slide, the gold still shows.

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
| Hospital claim | Replaced 2026-12-12 by the hospital order (v0.9.7): the card waits at its spot, open slots in front of it when the queue is short |
| Target busy (replaces auto-switch) | No switch to Outside anymore, no SWITCHED tag. Card keeps its target, with a warning tag (hospital with time left, abroad, traveling, jail). Hospital with a countdown: hospital order (2026-12-12) |
| CAT sync (2026-12-12) | Every call visible in CAT has a card. A card that left with a hit comes back only with a new call, at the back (CAT cancels a call when its target is hit) |
| Kill feed hits (2026-12-12) | A hit removes the hitter's own card on the target they hit |
| Manual moves (2026-12-12) | A card put in place by hand stays there and moves up with the queue. The hospital order leaves it alone |
| Outside hit needed button (2026-12-12) | Full control and Chain watchers: adds an "Outside hit needed" card at #1, in front of everyone |
| Chain watchers | By name only. Position checkboxes removed |
| Connection details | Hidden from players ("Connected as", "in queue", "Reading") |
| Footer (2026-12-13, replaces) | Bottom of the panel, for everyone: "Chain Queue Script vX.X [Check for updates]", then "built by Hashul [4514625] @ The Great Stag" |
| Delete own card | Any member can delete their own cards. Leader/Co-leader/Chain watchers can delete any card |
| Bonus slot target | Follows the claimer's current CAT call target (Outside when no call), until someone sets it by hand |
| Torn PDA wait | Long-poll waits 50 s per request (`pollWaitSeconds` in config if it ever needs lowering) |
| Before Accept | The script sends nothing at all. "Not now" leaves a one-line "Chain Queue is off" with a Turn on button |
| Chain view | The panel shows on the chain view too, above "Recent attacks" |
| Full control | Leaders can give Leader powers (Settings included) to players by name. Hashul [4514625] is in that list by default in faction 50424 (`defaultFullControl` in config), until a leader saves Settings without him |
| Danger colors | "Lost vs target" and the chain-at-risk flash stay red, the only color outside The Great Stag palette |
| Flicker at 1:10 | Everyone sees the next card flicker |
| Sound (2026-12-13) | None. Removed with its settings, the speaker button and the sound test: CAT already beeps |
| Nobody queued at 1:10 | "Outside hit needed" card flickers for everyone |
| Server usage (2026-12-06) | Leaders see today's Cloudflare usage in Settings: three bars (server requests, queue room requests, storage writes) against the free plan, one bar per hour, and the pace for the day |
| Page warning (2026-12-06) | When a member's page is missing a part Chain Queue reads, Leaders and Chain watchers see "Chain Queue can't read: ..." with who saw it. Members do not see it |
| Daily limit (2026-12-06) | If the free plan runs out, every panel says so and shows when it comes back (00:00 UTC, in the member's own time) |
| Every war (2026-12-09) | The script is for every kind of war. Docs and code never single out one kind |
| Chain mode (2026-12-09) | Outside a war the script runs on the chain view, Outside hits only. Hold mode: one hit each time the timer reaches 1:00 (no push mode: pushing needs no queue) |
| Peace (2026-12-12) | "Chain" mode is called Peace for players. Settings: Auto / War / Peace |
| Push and Hold (2026-12-12) | Two war styles. Push (ATK ASAP): hit as soon as the target is out, open slots only show the gaps to fill with Outside hits (enough to reach the next target). Hold (ATK 1:00): today's 1:00 rule. Push when a war starts. Full control and Chain watchers switch it. Push: the card flickers on its owner's screen once their target is out |
| Open slots grouped (2026-12-12) | Three or more open slots in a row: one card |
| Paused height (2026-12-12) | The panel keeps its size while paused |
| Clear queue spot (2026-12-12, replaces v0.9.7) | Next to Who's on and Settings |
| Auto mode switch (2026-12-09, changed 2026-12-11) | The script detects a war by itself and switches. Full control can force War or Chain (see below) |
| Bonus in chain mode (2026-12-09) | Whoever's card lands on a bonus number gets the bonus style. No claim |
| Who's on (2026-12-09) | Own section, can be hidden. Full control and Chain watchers only. The count is for everyone (2026-12-13) |
| Copy queue (2026-12-09) | One line, names and hit numbers only. Button for everyone. Copy only: no writing in the chat, no auto-send (Torn rules) |
| Roles in chain mode (2026-12-09) | Same roles as in wars |
| Mode switch details (2026-12-09) | War starts: queue stays. War ends: enemy targets become Outside, order kept |
| War detection (2026-12-09 evening, 2026-12-13) | Torn's war box decides: "waiting" = no war yet, WINNER / LOSER = war over. CAT's bonus row is not a war sign |
| Mode display (2026-12-09 evening) | No label for players. Full control sees it in Settings, before Server usage |
| Force the mode (2026-12-11) | Auto / War / Chain switch in Settings, Full control only. Forced stays until someone picks Auto, even through the 12 h wipe |
| Copy queue spot (2026-12-11) | Last button of the queue section |
| Chain dies (2026-12-09 evening) | Timer 0 or count 0: standby, alerts stop, cards kept for the next chain |
| Panel closed (2026-12-13, replaces "Chain under 10") | Closed on every page load. Closed = Chain Queue off, no calls, nothing running. It starts only when the member opens it |
| Wording outside war (2026-12-09 evening) | "Hits", never "outside hits" |
| Settings (2026-12-13, replaces "Settings for everyone") | Full control only. Members have no settings left, so no button. Alert times fixed: 1:10 flicker, 0:30 red flash |
| X watching (2026-12-13) | Small text in the header, for everyone: how many members have the panel open. Replaces the speaker button |
| Who's on + Settings (2026-12-09 evening) | One toggle row, each on or off, Who's on shown first |
| Users list (2026-12-09 evening) | Full control sees everyone who used Chain Queue in the last 24 h, under Who's on |
| Look (2026-12-09 evening) | CAT-style bars in our gold. Light version when Torn is in light mode |
| Page warning wording (2026-12-09 evening) | No "watch the chain timer yourself". CAT's war status bar is no longer checked |
| Shifts (2026-12-09) | Idea on hold: members sign up for time blocks. Not built |
| Chain goal (2026-12-09) | Not wanted |
| Tabbed away (2026-12-10) | The whole script is dead when the page is not in view, on purpose (Torn rules) |
| Where the panel shows (2026-12-10) | Faction page and chain view, at all times, war or not, whatever the mode |
| Phone cards (2026-12-10) | Tap a card to open its buttons |
| Drag on phones (2026-12-10) | Small handle on the far left of each card, phones only |
| Reorder animation (2026-12-10) | Everyone sees it |
| Member list, second Torn API call, Chain watchers by position (2026-12-13, replaces the 2026-12-10 postpone) | Dropped. Not doing it. One Torn API call per member per day stays the rule |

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
- Consent text changed: raise `CONSENT_VERSION` in the userscript, everyone is asked again. The screen also says: keep the page in view, a background tab will not warn you, use at your own risk, approval from Torn staff pending.
- Without consent, the script does nothing. A member only sees and edits their own faction's queue.

ToS table:

| Field | Value |
| --- | --- |
| Data storage | Persistent. Full control and Chain watcher names: until a leader removes them. Queue, hits, CAT calls, enemy statuses: deleted after 12 h with no chain activity. Name, player ID, position: 24 h after each login, then deleted the next time the faction uses Chain Queue. On the device: settings, 24 h login, faction member names |
| Data sharing | Faction: page facts go to faction members using Chain Queue. Everyone sees how many have the panel open; Full control and Chain watchers see who; Full control also sees who used it in the last 24 h. Server run by Hashul [4514625], on Cloudflare |
| Purpose of use | Competitive advantage: chain coordination for faction chains and wars |
| Key storage and sharing | Not stored, not shared. Reuses your CAT key: sent to the Chain Queue server once a day for one Torn API call (name, faction, position), then dropped |
| Key access level | Public (user: profile) |
| Torn staff review | Approval pending |
| Outside services | torn-chain-queue.marelecerb.workers.dev (Cloudflare): CAT key once a day, chain and war facts from your page, live link (stream on PC, long-polling on Torn PDA), only while the panel is open and the page is in view |

## Hard rules (Torn scripting rules + our own)

1. Read only the page the member is viewing. Never load or scrape other pages.
   Torn's rule: a script may only use the API or "a page you have loaded manually and are currently viewing" (penalty: game ban). Since v0.9.2, tab hidden or window not focused = everything is off: no reading, no sending, no link to the server, no timer. Since v1.0 the same holds while the panel is closed, and it starts closed on every page load: Chain Queue runs only after the member opens it. What was read and not sent yet is thrown away. The panel shows "Paused: keep this page in view" and no chain data. It starts again by itself when the member is back.
   Scripts before 0.9.2 are refused by the worker (`minScript` in config), because they kept working in the background.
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
| Panel anchor, faction page | `#faction_war_list_id, .f-war-list.war-new` (insert our panel after it) | | Our faction page, no view open |
| Chain count | `.chain-box-center-stat` | 398 | Both views |
| Chain timer | `.chain-box-timeleft` | 04:35 | Both views |
| Next bonus / claim | `#cat-bonus-claim-row` | Next bonus (500): unclaimed [claim] | Both views |
| All faction calls | `.call-button[data-call-state]` | `other:RoelerNL:<callId>:online`, `my:Hashul:<callId>:`, `none:locked` | Player list view |
| Called target | `data-cached-member-id`, `data-cached-member-name` on the call button | 4436707, OynxVale | Player list view |
| Enemy row | `li.enemy[data-cat-uid][data-cat-status]` | 4299724, offline | Player list view |
| Enemy status | class of `.status` in the row: `okay`, `hospital`, `traveling`, `abroad`, `jail`, `federal` (the text shows a countdown or a country, so we read the class) | `hospital` shows 00:18:45 | Player list view |
| Our members | `li.your`, name in `.honor-text:not(.honor-text-svg)` | Hashul | Player list view |
| War status bar (CAT) | `#cat-war-status-bar` (presence only) | | Player list view |
| War signal | Torn's war box `[class*="rankBox___"]`: a `waiting___` part (not started) or a `resultText___` WINNER / LOSER label (over) means no war; neither means a running war. Or CAT's `#cat-war-status-bar` saying "War: on" | The Kingsmen vs Ethereal Blade: waiting 2:23:05:08 (2026-12-09), WINNER 1,816 to 12 (2026-12-13) | Both views (CAT bar: player list) |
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
- Page health: on each view the script checks the parts it should find (war mode, rank: chain box, Call buttons, enemy list, our members, bonus row; war mode, chain: chain box, bonus row, Recent attacks once the chain is past 10; chain mode, chain: chain box, Recent attacks). A part missing for 10 s (`healthStableSeconds`) is reported once (`health` message). A member whose page has a part the worker flagged clears it right away (at most once a minute). Flagging only happens when a member's own page changes.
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
| v0.9.0 | about 3,400 (timer drift threshold 2 s instead of 3 s) | 29 (a full day of busy war fits) |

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
- Footer at the bottom of Settings: "Chain Queue Script vX.X [Check for updates]", then "built by Hashul [4514625] @ The Great Stag". Name and ID link to https://www.torn.com/profiles.php?XID=4514625, "The Great Stag" links to https://www.thegreatstag.com/.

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

Script to worker: `hello`, `war`, `calls`, `chain`, `targets`, `hit`, `join`, `setTarget`, `leave`, `admin`, `settings`, `health`, `mode`.

| Type | Fields |
| --- | --- |
| `war` | `on` (true: the page shows a war; false: it shows the chain box and no war parts). The worker decides the mode |
| `calls` | `calls: [{ callId, caller, targetId, targetName }]` (every call on the page) |
| `chain` | `count, timer` (seconds), `nextBonus, claimer` |
| `targets` | `targets: [{ id, status, name, outIn }]` (name optional, used for the leaders' target dropdown; `outIn` = seconds left in hospital) |
| `hit` | `n` (chain number or null), `hitter, target, result` (`"hit"` or `"lost"`), `key` (the kill feed line or attack log link it came from; repeats are dropped) |
| `health` | `view` (`"rank"` or `"chain"`), `missing` (page parts not found: `chain`, `calls`, `enemies`, `members`, `bonus`, `attacks`) |
| `join` | none (Outside by default) |
| `setTarget` | `slotId, target` (`"outside"` or `{ id, name }`) |
| `leave` | `slotId` (own card, or any card for admins) |
| `admin` | `action`: `reorder` (slotId, toIndex), `add` (owner, target), `remove` (slotId), `setTarget`, `clear` |
| `mode` | `force`: `auto`, `war` or `chain` (v0.9.5). Full control only. War or Chain stays until Auto |
| `settings` | `grants: { positions: [], names: [...], leaders: [...] }` (`names` = Chain watchers, `leaders` = Full control, both by name; `positions` ignored). Leader/Co-leader/Full control only. Kept between wars |

Leaders also receive `settings: { grants, positions, names }` in every state (positions and names of members logged in to Chain Queue), for the Settings screen.
Leaders and Chain watchers also receive `enemies: [{ id, name, status, ok }]` (available first) for the target dropdown, and `health: [{ part, by, ago }]` (page parts some member could not read).
Leaders also receive `usage: { day, worker, durable, writes, hours[24], pacePerHour, endOfDay, resetAt, limits, prev }` for the Settings screen.
Everyone receives `seen: { calls, targets, hosp, hits, missing, mode, forced, warAgo }`: what the worker already knows from the page (calls as one string, enemy statuses, hospital seconds left, newest hit keys, flagged page parts, the mode, seconds since a member last said "war is on").
Everyone receives `lastMove: { id, n }` (or null): the last card moved by hand. `n` goes up by one at each accepted reorder; the script glows once per new `n`.
Everyone receives `style` (v0.9.8: `"push"` or `"hold"` in war, null in Peace). Message `{ type: "style", style }` (Full control and Chain watchers). Cards carry `k` (place from the head) and, in Push, `eta` from the push order. Grouped open slots carry `count` and `nEnd`.
Everyone receives `mode` (`"war"` or `"chain"`; `chain` is Peace) and `forced` (`"war"`, `"chain"`, or null when detected automatically). In chain mode `chain.nextBonus` is the next number from `bonusHits` and `claimer` is null.
Everyone receives `watching` (v1.0, number of members with the panel open). Leaders and Chain watchers also receive `online: [names]` for "Who's on". Full control also receives `users: [{ name, ago }]` (logged in during the last 24 h). `chain.standby` is true when no chain is running. Enemies are not sent in chain mode.

CAT key location (from CAT's public code, 2026-12-05): page `localStorage`, `cat_api_key_script`, fallback `cat_torn_api_key`, plain text. Built into the script as `CAT_KEY_NAMES` (from 0.9.6). The server cannot change it. Config `catKeyStorage` stays only for scripts before 0.9.6.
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

Cards carry `pinned: true` when they are a claimed bonus slot (fixed chain number, cannot be moved). Card flags: `bonus`, `targetBusy` (+ `targetStatus`, `targetOutIn` seconds), `taken` (+ `takenBy`), `lost` (+ `lostVs`), `afk`, `grace` (+ `graceMs`), `empty`, `outsideNeeded`. Cards carry `eta` (seconds) when fewer than 10 are queued, and `hospWait: true` while the hospital order holds them back. Open slots (no card) can sit in front of a waiting card. A card with `outsideCard: true` (no owner, flag `outsideNeeded`) is the "Outside hit needed" card added by Full control or a Chain watcher (v0.9.7). Admin action `outsideNeeded` adds it. Roles: `leader` (Leader, Co-leader, Full control), `watcher`, `member`. The panel shows `leader` as "Full control".
