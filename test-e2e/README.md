# Browser test for the userscript

Runs `userscript/chain-queue.user.js` in Chromium on a fake Torn war page, with fake Tampermonkey functions,
a fake CAT key and a fake Torn API, against the worker running locally.

1. `node test-e2e/fake-torn.mjs &` (fake Torn API on 127.0.0.1:8799)
2. `echo TORN_API_BASE=http://127.0.0.1:8799 > .dev.vars` (local only, gitignored)
3. `rm -rf /tmp/cq-state && npx wrangler dev --port 8787 --ip 127.0.0.1 --persist-to /tmp/cq-state &`
4. `node test-e2e/run.cjs userscript/chain-queue.user.js` (set `PLAYWRIGHT_PATH` if playwright is installed globally, and `CHROME_PATH` to use an already installed Chromium)

Start from an empty state folder each run: the checks count queue entries.
`fixtures/` holds trimmed copies of saved Torn pages: player list view and chain view (2026-12-05), chain view before a war (2026-12-09), and Torn's war box after a war (2026-12-13, `postwar-rank.html`, used by `worker/test/readers.test.js`). Sections 8 and 9 run the readers on them.

Fake keys: `AAAAAAAAAAAAAAAA` = Boss (Leader), `BBBBBBBBBBBBBBBB` = KiwiGuy26 (Member), `DDDDDDDDDDDDDDDD` = Hashul (Leader of test faction 60000), `FFFFFFFFFFFFFFFF` = Cardy (Leader) and `GGGGGGGGGGGGGGGG` = Mate (Member) of faction 70000, `HHHHHHHHHHHHHHHH` = Alerty (Leader) and `IIIIIIIIIIIIIIII` = Buddy (Member) of faction 80000 (alerts), `CCCCCCCCCCCCCCCC` = no faction.

v1.0: the panel starts closed and Chain Queue is off until a member opens it. `newPage` opens it (clicks the header), like a member would. Pass `closed: true` to keep it closed. Section 7 checks that a closed panel makes zero requests.

Section 12 replaces the browser's sound with a fake that counts every tone. Since v1.0 Chain Queue plays no sound, so the checks expect zero tones.

## Other tests

- `harness.cjs`: shared helpers (fake Tampermonkey, fake sound, fake Torn page, `openPanel` / `closePanel`). Counts every request in `page.reqs`. `page.limit = true` answers like Cloudflare's daily limit; `page.goOffline()` / `page.goOnline()` drop the member's network.
- `sim.cjs`: a fake war page with a small world behind it (chain, 20 enemies, calls, kill feed), for the two tests below.
- `budget.cjs`: 20 members (keys `M000000000000001` to `M000000000000020`, faction 90000, the first is Leader), one busy war hour played in 6 minutes. Prints requests per hour and per day against the free plan. Same setup as `run.cjs` (fake Torn API + local worker, empty state). `SIM_DESKTOP`, `SIM_PDA`, `SIM_MINUTES` to change it. About 10 minutes.
- `stress.cjs`: starts and restarts its own local worker (start only the fake Torn API). Worker restart mid-war, a member's network drop, 40 fast hits. About 5 minutes.

Fake keys added for section 14: `JJJJJJJJJJJJJJJJ` = Watchy (Leader) and `KKKKKKKKKKKKKKKK` = Pal (Member) of faction 95000.

Section 15 (v0.8.0, chain mode): `LLLLLLLLLLLLLLLL` = Chainy (Leader), `NNNNNNNNNNNNNNNN` = Mo and `OOOOOOOOOOOOOOOO` = Pip (Members) of faction 97000. It uses the saved chain view with CAT's war parts taken out (no real no-war page saved yet).

Budget test in chain mode: `SIM_MODE=chain node test-e2e/budget.cjs userscript/chain-queue.user.js` (chain view, no CAT, 15 hits per hour).

Section 16 (v0.9.0): `PPPPPPPPPPPPPPPP` = Lumi (Leader) of faction 98000. It uses `fixtures/prewar-chain.html`, the chain view saved on 2026-12-09 (war declared, Torn's war box "waiting", chain 3, CAT's bonus row shown with no war): war detection, the panel closed and off at load, chain over, Torn's timer, light mode.

The default fake page carries CAT's "War: on" bar, so it counts as a war page (CAT's bonus row and Torn's member list are no longer war signs).

Section 19 (v0.9.4, `touch.cjs`): `QQQQQQQQQQQQQQQQ` = Thumb (Leader) and `RRRRRRRRRRRRRRRR` = Finger (Member) of faction 99000. Phone layout at four widths, drag by touch, reorder animation, redraw while typing.
