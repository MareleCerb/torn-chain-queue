# Browser test for the userscript

Runs `userscript/chain-queue.user.js` in Chromium on a fake Torn war page, with fake Tampermonkey functions,
a fake CAT key and a fake Torn API, against the worker running locally.

1. `node test-e2e/fake-torn.mjs &` (fake Torn API on 127.0.0.1:8799)
2. `echo TORN_API_BASE=http://127.0.0.1:8799 > .dev.vars` (local only, gitignored)
3. `rm -rf /tmp/cq-state && npx wrangler dev --port 8787 --ip 127.0.0.1 --persist-to /tmp/cq-state &`
4. `node test-e2e/run.cjs userscript/chain-queue.user.js` (set `PLAYWRIGHT_PATH` if playwright is installed globally, and `CHROME_PATH` to use an already installed Chromium)

Start from an empty state folder each run: the checks count queue entries.
`fixtures/` holds trimmed copies of the two saved Torn pages (player list view and chain view, 2026-12-05). Sections 8 and 9 run the readers on them.

Fake keys: `AAAAAAAAAAAAAAAA` = Boss (Leader), `BBBBBBBBBBBBBBBB` = KiwiGuy26 (Member), `DDDDDDDDDDDDDDDD` = Hashul (Leader of test faction 60000), `FFFFFFFFFFFFFFFF` = Cardy (Leader) and `GGGGGGGGGGGGGGGG` = Mate (Member) of faction 70000, `HHHHHHHHHHHHHHHH` = Alerty (Leader) and `IIIIIIIIIIIIIIII` = Buddy (Member) of faction 80000 (alerts), `CCCCCCCCCCCCCCCC` = no faction.

Section 12 replaces the browser's sound with a fake that counts every tone, so beeps and alarms can be checked.
