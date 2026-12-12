# Chain Queue: Roadmap and status

Last update: 2026-12-12 (v0.9.7)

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

## Step 1: worker core (DONE 2026-12-05)

- [x] Router (`worker/src/index.js`): `/ping`, `/config`, `/login`, `/stream`, `/poll`, `/send`. CORS for `https://www.torn.com`. Step 0 test routes `/echo` and `/ws` removed.
- [x] War room (`worker/src/room.js`): one SQLite-backed Durable Object **per faction**. Holds queue + sessions + Chain watcher grants. Alarms wake it for the 5 s grace, the hit wait, the 1:10 / 0:30 alerts and the 12 h wipe.
- [x] Free plan design: members never connect to the room directly. The front Worker holds the SSE stream / long-poll and listens to the room through a hibernating WebSocket, so the room sleeps between changes (no duration bill). Free plan: 100,000 DO requests/day, 13,000 GB-s/day.
- [x] Rules module (`worker/src/rules.js`): pure functions, 61 vitest tests (`npm test`) covering every rule in SPEC.md.
- [x] Config module (`worker/src/config.js`): selectors, timings, slot rules, colors, flags. Bump `version` on every change.
- [x] Wrangler: `ROOMS` binding + `new_sqlite_classes` migration `v1`.
- [x] Login built now (owner said no temporary dev auth): `/login` makes one Torn API call (`user?selections=profile`, Public key), stores a random 24 h token in the room's SQLite, drops the key. No secret to configure.
- [x] Local end-to-end test with a fake Torn API: login, refusals, send, stream, poll, alarms.

## Step 2: consent + settings (DONE 2026-12-05)

- [x] Userscript `userscript/chain-queue.user.js` v0.2.0 (replaces nothing, Step 0 script stays as reference).
- [x] Consent screen + ToS table above the war list. Nothing is sent before Accept. "Not now" turns it off (Turn on button, or Tampermonkey menu "show consent again").
- [x] Login: reads CAT's key from the page (`cat_api_key_script`), calls `/login`, keeps only the 24 h token. Re-login on expiry.
- [x] Live link: SSE stream on desktop, long-poll on Torn PDA, auto fallback to long-poll if the stream gives nothing in 12 s, reconnect with backoff.
- [x] Settings for Leader/Co-leader: Chain watcher grants by position (Leader/Co-leader not offered) and by name. Saved in the room, applied to every open connection right away.
- [x] Rules: members can delete their own cards (`leave`); bonus slot follows the claimer's CAT call target. 69 unit tests.
- [x] Browser test (Playwright, fake Torn page + fake CAT key + local worker): 17 checks, desktop and PDA modes.
- [ ] In game: install the script, Accept, check "Connected as <you> (Leader)". Then a second member checks their role.

## Step 3: readers (DONE 2026-12-05)

- [x] Selectors checked against the two saved pages (player list view and chain view). Fixes: enemy status read from the `.status` class (the text is a countdown or a country), CAT's war status bar in `#cat-war-status-bar`, our members from `li.your`, hitter faction from the profile link, kill feed time from `.cat-kf-ago[data-ts]`.
- [x] Readers in `userscript/chain-queue.user.js` v0.3.0, between `READERS:BEGIN` and `READERS:END`: chain box, calls, enemy statuses, kill feed, Recent attacks, war status bar, our members. Rules in SPEC.md "Readers".
- [x] Send only changes. Selectors and timings from worker config (`2026-12-05.3`).
- [x] The link, readers and panel run on the chain view too (panel above "Recent attacks", v0.3.1).
- [x] In game (v0.3.0): connected, live stream, "Reading: chain 425, 9 calls, 20 enemies, 1 kill feed lines".
- [x] Panel recolored with The Great Stag palette, footer tagline with links.
- [x] Tests: 15 reader unit tests on trimmed copies of the saved pages (`test-e2e/fixtures/`, 84 unit tests in total). Browser test sections 8 and 9: readers on both saved pages, countdown sends nothing, only changes are sent, enemy hits and old rows are skipped.

## Step 4: panel (DONE 2026-12-06)

- [x] Mount above `.faction-war` on `#/war/rank` and above `.chain-attacks-title` on `#/war/chain`, re-attached when Torn redraws.
- [x] Cards, card styles from config (palette), empty slots, + slot, Queue full, Outside needed, collapse header. Live countdown of the timer and time estimates.
- [x] Chain watcher controls: target dropdown, up/down arrows (Torn PDA), drag and drop (desktop), remove, Add to queue, Clear queue.
- [x] Settings: Full control by name (new) and Chain watchers. Hashul has Full control by default in faction 50424, removable by a leader.
- [x] Worker: `leaders` grants, `enemies` list for admins, `pinned` on bonus cards, Clear keeps enemy statuses. 90 unit tests.
- [x] Browser test sections 10 and 11 (cards on the saved page, every control, member view, Queue full): 63 checks.
- [ ] In game: check the cards during a war.

## Step 5: alerts (DONE 2026-12-06)

- [x] Userscript v0.5.0. The panel works out the alert from its own countdown (worker `alert` as backup), so it fires on time between updates.
- [x] 1:10: the next card flickers for everyone. Owner beeps every 10 s until the hit or 0:30. "Outside hit needed": everyone beeps.
- [x] 0:30: whole panel flashes red (collapsed too), one alarm for everyone. Beeps stop.
- [x] Missed turn: owner stays first, card keeps flickering.
- [x] Sound made in the script (Web Audio, no file, no request). Speaker button in the header, mute saved per member. "tap to enable sound" while the browser keeps sound locked.
- [x] Config `2026-12-06.2`: `timings.beepRepeatSeconds` (10).
- [x] Browser test section 12 (fake sound device counts beeps): 84 checks.
- [ ] In game: hear the beep at 1:10 on desktop and on Torn PDA, see the flicker and the red flash.

## v0.6.0: owner feedback after the first test (DONE 2026-12-06)

- [x] Hospital claim: card goes last, then later ready players go ahead of it until its turn comes after the target is out (worker `placeHospitalClaims`, readers send the hospital time left).
- [x] Auto-switch to Outside removed (it caused the many Outside cards with the SWITCHED tag). Cards keep their target with a warning tag: "hospitalized, out in 12:30", "target abroad", "target traveling", "target in jail".
- [x] Un-call grace 10 s (was 5 s).
- [x] Panel: connection details hidden, Settings button at the top, footer with the script version.
- [x] Settings: new Full control text, Chain watchers by name only, Test beep and Test alarm buttons.
- [x] Config `2026-12-06.3`. 100 unit tests, browser test 94 checks.
- [ ] In game: call a target in hospital, check where the card lands and its tag. Try the sound test buttons.

## v0.7.0: ready for a long war (DONE 2026-12-06)

- [x] Budget test (`test-e2e/budget.cjs`): 20 members, one busy war hour. v0.6.0 would hit the free plan after 3.6 h of busy war (about 27,800 requests per hour). v0.7.0: about 3,000 per hour, a full day fits. Details in SPEC.md "Free plan budget".
- [x] Fixed: Torn PDA resent the full page picture after every long-poll (a loop).
- [x] Page facts sent by one or two members instead of everyone (random wait, then skip what the worker knows). Hit reports carry a key, repeats dropped.
- [x] Room saves only real changes, sets its alarm only when the time changes.
- [x] Settings: Server usage today (three bars against the free plan, one bar per hour, pace for the day, yesterday's total).
- [x] Page warning for Leaders and Chain watchers when a member's page is missing a part the readers need (planned in the build plan, never built until now).
- [x] Daily limit message on every panel, with the time it comes back.
- [x] Stress test (`test-e2e/stress.cjs`): worker restart mid-war, a member's network drop, 40 fast hits. Every panel ends up matching the worker.
- [x] Browser test section 14 (usage, page warning, skipped repeats, daily limit). 115 unit tests.
- [x] War-day kit (Claude Doc): https://claude.ai/artifact/NKt9ebK8VsmZqcAKUqgH2p (member guide, Chain watcher cheat sheet, leaders, war-day checklist).
- [x] Config `2026-12-06.4`: `shareJitterMs`, `healthStableSeconds`, `freePlan`.
- [ ] In game: check Server usage today after a war hour, compare with the budget test.

## v0.8.0: chain mode, Copy queue, Who's on (DONE 2026-12-09)

- [x] Two modes, switched on their own for the whole faction: war mode (any war) and chain mode (no war, chain view only, Outside hits only). Worker decides from the pages' war signal (`war` message), with a 10 min wait before leaving war mode.
- [x] War starts: the queue stays. War ends: order kept, enemy targets become Outside, CAT war facts dropped.
- [x] Chain mode bonus: the card on a Torn bonus number (`bonusHits`) gets the bonus style. No claim.
- [x] Copy queue button (everyone): one line, names and hit numbers. Paste in faction chat by hand. Fallback box when the device refuses to copy.
- [x] Who's on section (Full control and Chain watchers), can be hidden. Worker memory only.
- [x] Mode label in the header. Consent text: data deleted after 12 h with no chain activity.
- [x] Page warning checks only the parts each mode needs.
- [x] Code, tests and docs speak of wars in general: the script is for every war.
- [x] Config `2026-12-09.1`: `warSignals`, `warRefreshSeconds`, `warOffSeconds`, `presenceGraceSeconds`, `bonusHits`.
- [x] Tests: 133 unit tests (new `chainmode.test.js`), browser test section 15 (chain mode, bonus, copy, Who's on, war switch), budget test in chain mode (`SIM_MODE=chain`).
- [x] In game: chain view outside a war saved (2026-12-09, war declared and waiting). It showed CAT's bonus row with no war: fixed in v0.9.0.
- [ ] In game: Copy queue on desktop and on Torn PDA.

## v0.9.0: owner feedback round (DONE 2026-12-09)

- [x] War signal: Torn's war box ("waiting" = not started) or CAT's "War: on" bar. CAT's bonus row, calls and enemy list no longer count (CAT shows them with no war). Old scripts' "war on" ignored (`sig: 2`).
- [x] CAT's war status bar no longer checked. Page warning wording calmer.
- [x] Bonus claimer: CAT words ("Wait") are not names (script and worker).
- [x] Timer: the panel copies Torn's chain timer every second. Chain reports corrected for their send wait. Drift threshold 2 s.
- [x] Chain under 10: panel closed by default. Chain over (timer 0 or count 0): standby, no timers, alarms stop, cards kept.
- [x] Outside a war: "hits", never "outside hits".
- [x] Who's on and Settings in one toggle row. Who's on pushes leaves (30 s grace). "Used in the last 24 h" for Full control.
- [x] Settings for everyone: Activate sound, beep and alarm sliders (0 to 5 min), Sound test. Admin part: Full control, Chain watchers (new text), Mode (show only), Server usage. Footer with Check for updates at the bottom.
- [x] Mode label removed from the header.
- [x] CAT-style bars in gold. Light version when Torn is in light mode.
- [x] Config `2026-12-09.2`: `latestScript`, `warBox`, `warBoxStats`, `warBoxIdle`, `warStatusOn`, `stylesLight`, `presenceGraceSeconds` 30, `reportTimerDriftSeconds` 2.
- [x] Tests: 144 unit tests (new `v090.test.js`, pre-war page fixture `prewar-chain.html`), 159 browser checks (new section 16).
- [ ] War day: check the war box when the war runs (switch to War) and after it ends (back to normal chain). Fix in config if Torn draws it differently.
- [ ] In game: light mode look, sliders on Torn PDA.

## v0.9.1: panel always visible (2026-12-10)

- [x] The panel shows on the faction page, the player list view and the chain view at all times, in war mode and in chain mode.
- [x] Faction page with no view open: the panel sits under Torn's row of war and chain boxes. Our own faction page only.
- [x] Config `2026-12-10.1`: `panelAnchorFaction`, `latestScript` 0.9.1. Browser test section 17.
- [ ] In game: check the spot on the faction page with no war, on desktop and Torn PDA.

## v0.9.2: Torn rules, only while the page is in view (2026-12-10)

- [x] Tab hidden or window not focused: no reading, no sending, no link, no sound, no timer. Panel says "Paused: keep this page in view".
- [x] New consent text (keep in view, own risk, not approved by Torn, full storage and sharing table). Everyone accepts again.
- [x] Worker refuses scripts before 0.9.2 (`minScript`), with a message to update.
- [x] Fixed: stopping and starting the link fast could open two connections, or drop to long-poll for good.
- [x] Config `2026-12-10.2`. Browser test section 18.
- [ ] In game: check the pause on Torn PDA (other app, other Torn PDA tab).
- [ ] Ask Torn staff to confirm the script is fine.

## v0.9.3: the faction page never freezes (2026-12-10)

Bug: since v0.9.1 the faction leader's page (iPhone, Torn PDA) freezes on loading, then goes white. v0.9.1 puts the panel under Torn's boxes and moves it back each time something takes that spot, forever.

- [x] One copy per page (mark `data-chain-queue` on `<html>`). An older copy's panel is left alone.
- [x] At most 5 panel moves per 5 s, then one retry 5 s later. Applies to every spot.
- [x] Browser test section 17b (`test-e2e/freeze.cjs`): each case freezes on 0.9.2 first, then passes on 0.9.3.
- [x] Config `2026-12-10.3`, `latestScript` 0.9.3. `minScript` stays 0.9.2.
- Found while testing: started twice, v0.8.0 and v0.9.0 already froze on the player list and the chain view. v0.9.1 added the plain faction page.
- Known limit: 0.9.3 started before an old 0.9.2 copy on the same page shows two panels (no freeze).
- [ ] In game: the leader updates to 0.9.3 and reloads his faction page. What starts the loop on his phone is not proven. Still freezing: get his full script list and Torn PDA version first.

## v0.9.4: phones and visible moves (2026-12-10)

- [x] Phone layout (Torn PDA, or a finger as main input): one-line cards, tap a card to open its buttons, big buttons and text. PC keeps its layout.
- [x] Drag handle on the left of each card (phones, Full control and Chain watchers).
- [x] No hover labels on phones (they stayed stuck on Android).
- [x] Reorder animation for everyone: cards slide, a card moved by hand glows gold (`lastMove`).
- [x] Fixed: the panel stopped redrawing while a text box or a dropdown had focus.
- [x] Config `2026-12-10.4`, `latestScript` 0.9.4. `minScript` stays 0.9.2. Terms unchanged.
- [x] Tests: `test-e2e/touch.cjs` (section 19), `worker/test/v094.test.js`.
- [ ] In game, Android Torn PDA: cards, drag handle, the stuck label, the slide.
- [ ] In game, Full control: tap Move up several times. The card moves away under the finger; tell us if that is annoying.

## v0.9.5: Copy queue spot, force the mode (2026-12-11)

- [x] Copy queue is the last button of the queue section, under Add to queue and Clear queue.
- [x] Full control can force the mode in Settings: Auto / War / Chain. Forced stays until someone picks Auto, through Clear queue and the 12 h wipe. Scripts send no war reports while forced.
- [x] README brought up to date.
- [x] Config `2026-12-11.1`, `latestScript` 0.9.5. `minScript` stays 0.9.2. Terms unchanged.
- [x] Tests: `worker/test/v095.test.js`, browser test section 20 (faction 96000).
- [ ] In game: Full control picks War before the war starts, checks the cards, then picks Auto.

## v0.9.6: Torn rules check (2026-12-11)

- [x] /torncompliance audit: no ban-level problem found. Fixes for the staff review:
- [x] Terms: Data storage is now "Persistent" (Full control and Chain watcher names stay until removed). New "Outside services" row. `CONSENT_VERSION` 3: everyone accepts again.
- [x] CAT key places built into the script (`CAT_KEY_NAMES`). The server can no longer change which key is read. Config `catKeyStorage` kept only for scripts before 0.9.6.
- [x] ToS table in README and in the script header.
- [x] Old Step 0 test script removed.
- [x] Config `2026-12-11.2`, `latestScript` 0.9.6. `minScript` stays 0.9.2.
- [ ] Remove `catKeyStorage` from the config once the whole faction is on 0.9.6.
- [ ] After the faction OKs it: git tag `v0.9.6`, then send the review mail to Velthir.

## v0.9.7: war feedback (2026-12-12)

- [x] Every CAT call has a card. A card that left with a hit comes back only with a new call, at the back (`usedCalls`).
- [x] Kill feed: a hit removes the hitter's own card on the target they hit.
- [x] Hospital order: a card on a hospital target waits at the first place whose turn comes after the target is out. Open slots in front of it when the queue is short. Replaces the hospital check. Cards moved by hand stay put.
- [x] "Outside hit needed" button next to + Take a spot (Full control and Chain watchers): a card at #1 that anyone can take.
- [x] "Add player to queue by name" in the first open slot (or the + card when none). Box hidden until the button, then Add / Cancel. Clear queue moved to admin Settings.
- [x] Name box on phone cards: no longer depends on the browser growing it (a member saw empty cards on Torn PDA, Android WebView 158). Cause on his page still to confirm.
- [x] Config `2026-12-12.1`, `latestScript` 0.9.7. `minScript` stays 0.9.2.
- [ ] Confirm the empty cards are gone on the member's phone.

## v0.9.8: war feedback, round 2 (2026-12-12)

- [x] CAT sync fix: 7 calls in CAT, 5 cards. Cause: a card that left with a hit blocked its CAT call for good, even when the hit was on someone else (Outside hit while the called target traveled). Now only a hit on the called target blocks it, and only for 60 s (`usedCallMs`). Old saved entries are dropped, so missing cards come back on deploy.
- [x] Chain mode is called Peace for players (code key stays `chain`).
- [x] War styles: Push (ATK ASAP, default when a war starts) and Hold (ATK 1:00). Full control and Chain watchers switch it in the chain bar. Push: owner beep once the target is out.
- [x] Three or more open slots in a row: one card.
- [x] Paused: the panel keeps its height.
- [x] Keep-in-view line removed from the live panel. Clear queue next to Who's on and Settings.
- [x] Config `2026-12-12.2`, `latestScript` 0.9.8. `minScript` stays 0.9.2 (older scripts still work; their time estimates ignore Push and grouped slots until they update).
- [ ] Watch a Push war: gap count and ASAP times right? Is 60 s enough for CAT to drop a call after its target is hit?

## Postponed from v0.9.4, for after the war (owner, 2026-12-10)

The owner postponed both. Ask for the owner's OK on the second Torn API call and the new terms before building.

### Add a player (handoff section 6)

- A "+ Add a player" button opens a list inside the panel (PC and phones). It replaces the name box. Tap again to close.
- Search box on top, one row per faction member. A tap adds that player at the end, with Outside. The list stays open.
- Members who are on come first, then A to Z. Tags: "on now", and "in queue x2" with the real count.
- Real faction members only, no "add anyway". The worker refuses other names from any script version (`bad_add`, "Unknown player name.").
- No list yet: nobody can be added by hand, show "The member list is not ready yet.". CAT calls and + Take a spot still work.
- Where names come from: at `/login`, if the stored list is missing or over 1 h old, a second Torn API call with the same key (the faction's members), then the key is dropped. Names and positions only. The new list replaces the old one.
- Anyone with a valid Chain Queue login also counts as a member. The call fails: the login still works, the old list stays.
- `GET /roster`, Full control and Chain watchers only, called once each time the list opens. Not in every state. Add it to the version check in `index.js`.
- Only logins from that version or newer trigger the call (older ones agreed to ONE call).
- Check Torn's own API docs first (v2 has `/faction/{id}/members`; unofficial docs say a Public key is enough).
- Terms: key row "up to two Torn API calls (your profile, and your faction's member list), then dropped". Storage row: faction member names and positions, kept until a newer list replaces them. Raise `CONSENT_VERSION` to 3. Same changes in SPEC.
- Gap found: a login lasts 24 h, so the list could stay empty for a day after the update. Accepting the new terms must log in again.
- Checks: a name that is not a member refused, a real one works, no list yet refused; list fetched when old, not when fresh, not for an older script, a failed call does not block the login, the key is never stored; `/roster` refused to plain members; search, add two in a row, tags, a member sees no button; everyone asked again, nothing sent before Accept.

### Chain watchers by position (handoff section 7, needs the list above)

- In Settings, above the Chain watchers names: one checkbox per faction position with its number of members ("Chain command (6)"). Full control only.
- Ticked and saved: every member with that position is a Chain watcher. Unticked: they lose it, unless also listed by name.
- Leader and Co-leader not offered. A position nobody holds is not offered. A ticked one that becomes empty stays as "(0)".
- Position changes in Torn apply at the next list refresh.
- No list yet: show "The member list is not ready yet.", and saving must not clear ticked positions.
- Nothing ticked at first. New field (`watcherPositions`), not the old `grants.positions`. A save from an older script leaves it unchanged.
- It replaces the "Chain watchers: by name only" decision in SPEC.
- Checks: tick, untick, name plus position, position change after a refresh, empty position, a 0.9.3 save keeps the ticks, members and Chain watchers cannot change them.

## Step 6: live war

- [ ] Before the war: try chain mode on a normal faction chain (free practice of the queue and alerts).
- [ ] Whole faction on v0.9.5 (Torn PDA members: update by hand), one Chain watcher on standby. Use the war-day checklist in the War-Day Kit doc. Check Settings shows "Mode: War" when the war starts. If detection misses it, Full control picks War in Settings. Collect feedback.

## Ideas on hold

- Shifts: members sign up for a time block ("I cover 20:00 to 22:00"). Not built.
- Practice mode (leader-only fake turn): proposed, not answered.

## To confirm in game

- Step 3: open the war page, check the status line ("Reading: chain ..., N calls, N enemies, war on page").
- The bonus row text once a bonus is claimed (the reader expects the claimer's name after the colon; saved pages only had "unclaimed").
- Kill feed lines for normal hits (saved pages only had a STOLEN line).

- `--` rows in Recent attacks are failed attacks.
- A hit resets the chain timer to about 5:00.
- Sound on Torn PDA (its web view may block sound differently from Chrome).
- Sound with the Torn tab in the background (Chrome slows timers in hidden tabs; the first beep still comes with the worker's 1:10 update).
