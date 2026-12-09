// Browser test for userscript/chain-queue.user.js against a local worker and a fake Torn API.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const fs = require("fs");
const SCRIPT = fs.readFileSync(process.argv[2], "utf8");
const LOCAL = "http://127.0.0.1:8787";
const WORKER = "https://torn-chain-queue.marelecerb.workers.dev";
const FIX = (name) => fs.readFileSync(require("path").join(__dirname, "fixtures", name), "utf8");
const PAGE = `<html><head></head><body><div id="top">Torn</div><div class="faction-war">ENEMY LIST</div></body></html>`;
const out = (...a) => console.log(...a);
let failures = 0;
const check = (ok, label) => { out((ok ? "PASS " : "FAIL ") + label); if (!ok) failures++; };

const { makeHarness } = require("./harness.cjs");
const { newPage, text, seen, waitText, api } = makeHarness({ script: SCRIPT, log: out });

(async () => {
  // CHROME_PATH: use an already installed Chromium when the Playwright version has no browser of its own.
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

  out("--- 1. consent screen, nothing sent before Accept");
  const p = await newPage(browser, { catKey: "AAAAAAAAAAAAAAAA" });
  let t = await waitText(p, /Accept/);
  check(/reuse your CAT API key to check your faction/.test(t) && /Key access level/.test(t), "consent text + ToS table shown above the war list");
  check(await p.evaluate(() => document.querySelector("#chain-queue").nextElementSibling.className === "faction-war"), "panel sits right above .faction-war");
  await p.waitForTimeout(1500);
  check((await p.evaluate(() => window.__gmCount)) === 0, "zero requests before Accept");
  await p.screenshot({ path: "/tmp/cq-1-consent.png", clip: { x: 0, y: 0, width: 800, height: 330 } });

  out("--- 2. Accept: login with CAT key, live stream");
  await p.click("text=Accept");
  t = await waitText(p, /Connected as/);
  check(/Connected as Boss \(Full control\)/.test(t) && /live stream/.test(t), "logged in as Boss (Leader: Full control) over live stream");
  const vis = await seen(p);
  check(!/Connected as|in queue\. Link|Reading:/.test(vis), "connection details are hidden from players");
  check(await p.evaluate(() => document.querySelector("#chain-queue .cq-body").firstElementChild.classList.contains("cq-settings-btn")), "Settings button sits at the top, right under the header");
  check(/Chain Queue Script v0\.8\.0 built by Hashul \[4514625\] @ The Great Stag/.test(vis), "footer shows the script version");
  check(await p.evaluate(() => !JSON.stringify(window.GM_getValue("cq_session", {})).includes("AAAA")), "API key not stored by Chain Queue");

  out("--- 3. live update from another member");
  const kiwi = await api("/login", null, { key: "BBBBBBBBBBBBBBBB" });
  await api("/send", kiwi.token, { type: "chain", count: 217, timer: 180 });
  await api("/send", kiwi.token, { type: "join" });
  t = await waitText(p, /1 in queue/);
  check(/Chain 217/.test(t) && /1 in queue/.test(t), "Boss's panel updated live after KiwiGuy joined");

  out("--- 4. Settings (leader)");
  await p.click("text=Settings");
  t = await waitText(p, /Chain watchers/);
  check((await p.locator("#chain-queue .cq-settings input[type=checkbox]").count()) === 0, "Settings has no position checkboxes (Chain watchers by name)");
  check(/Gives specific users control over the chain queue, allowing them to add\/remove and reorder\. Add them by name, separated by a comma/.test(t), "new Full control text");
  check(await p.evaluate(() => document.querySelector("#chain-queue textarea.cq-leaders").value === "Hashul"), "Full control list starts with Hashul (default)");
  const hashulEB = await api("/login", null, { key: "EEEEEEEEEEEEEEEE" });
  check(hashulEB.role === "leader", "Hashul (position Member) has Full control by default");
  await p.fill("#chain-queue textarea.cq-names", "KiwiGuy26, Hashul, Sk8trix");
  await p.click("#chain-queue button.cq-main");
  t = await waitText(p, /Saved\./);
  check(/Saved\./.test(t), "grants saved");
  await p.screenshot({ path: "/tmp/cq-2-settings.png", clip: { x: 0, y: 0, width: 800, height: 330 } });
  const kv = await api("/poll", kiwi.token);
  check(kv.you && kv.you.role === "watcher", "KiwiGuy (by name) is now a Chain watcher");
  check(!kv.settings, "non-leaders do not get the Settings data");
  const forbidden = await api("/send", kiwi.token, { type: "settings", grants: { positions: [], names: [] } });
  check(forbidden.error === "forbidden", "a Chain watcher cannot change Settings");
  check((await api("/poll", hashulEB.token)).you.role === "leader", "Hashul still has Full control after the leader saved");
  check(!!(await api("/poll", hashulEB.token)).settings, "Hashul gets the Settings data");
  const boss = await api("/login", null, { key: "AAAAAAAAAAAAAAAA" });
  await api("/send", boss.token, { type: "settings", grants: { positions: [], names: ["KiwiGuy26", "Sk8trix", "Hashul"], leaders: [] } });
  // Hashul is a Chain watcher by name here, so he drops to watcher, not leader.
  check((await api("/poll", hashulEB.token)).you.role === "watcher", "the leader can remove Hashul from Full control");

  out("--- 5. Torn PDA: long-poll");
  const pda = await newPage(browser, { catKey: "BBBBBBBBBBBBBBBB", pda: true });
  await pda.click("text=Accept");
  t = await waitText(pda, /Connected as/);
  check(/long-poll/.test(t) && /Chain watcher/.test(t), "PDA connects with long-poll, sees its watcher role");
  await api("/send", kiwi.token, { type: "join" });
  t = await waitText(pda, /2 in queue/);
  check(/2 in queue/.test(t), "PDA panel updated through long-poll");

  out("--- 6. Not now, and missing CAT key");
  const off = await newPage(browser, { catKey: "AAAAAAAAAAAAAAAA" });
  await off.click("text=Not now");
  t = await waitText(off, /is off/);
  check(/Chain Queue is off/.test(t), "Not now turns the script off");
  await off.waitForTimeout(1000);
  check((await off.evaluate(() => window.__gmCount)) === 0, "still zero requests after Not now");
  const nokey = await newPage(browser, {});
  await nokey.click("text=Accept");
  t = await waitText(nokey, /needs the API key/);
  check(/needs the API key you set in CAT/.test(t), "clear message when CAT has no key");

  out("--- 7. collapse");
  await p.click("#chain-queue .cq-head");
  t = await text(p);
  check(!/Connected/.test(t) && /show/.test(t), "header click collapses the panel");

  out("--- 8. readers: player list view (saved page)");
  // Hashul is in a separate test faction (60000), so this room starts empty.
  const rank = await newPage(browser, { catKey: "DDDDDDDDDDDDDDDD", html: FIX("war-rank.html") });
  await rank.click("text=Accept");
  t = await waitText(rank, /Reading: chain 398/);
  check(/Reading: chain 398, 5 calls, 20 enemies, 1 kill feed lines, war on page\./.test(t), "status line shows what the readers see");
  check(/Chain Queue Script v0\.8\.0 built by Hashul \[4514625\] @ The Great Stag/.test(t), "tagline shown");
  check(await rank.evaluate(() => {
    const a = [...document.querySelectorAll("#chain-queue .cq-foot a")].map((x) => x.href);
    return a[0] === "https://www.torn.com/profiles.php?XID=4514625" && a[1] === "https://www.thegreatstag.com/";
  }), "tagline links to the profile and to The Great Stag");
  await rank.waitForTimeout(2600); // page facts wait up to 2 s (shareJitterMs) before they are sent
  const types = (pg) => pg.sent.map((m) => m.type);
  const count = (pg, ty) => pg.sent.filter((m) => m.type === ty).length;
  check(count(rank, "chain") === 1 && count(rank, "calls") === 1 && count(rank, "targets") === 1, "first read sends chain, calls and targets once each (" + types(rank).join(",") + ")");
  check(count(rank, "hit") === 0, "old kill feed line (hours ago) is not sent as a hit");
  const chainMsg = rank.sent.find((m) => m.type === "chain");
  check(chainMsg.count === 398 && chainMsg.timer === 275 && chainMsg.nextBonus === 500 && chainMsg.claimer === null, "chain message: count, timer, bonus");
  check(rank.sent.find((m) => m.type === "targets").targets.length === 20, "all 20 enemy statuses sent the first time");
  const kostik = rank.sent.find((m) => m.type === "targets").targets.find((x) => x.id === 4091205);
  check(kostik && kostik.status === "Hospital" && kostik.outIn === 1125, "hospital time left sent with the status (" + JSON.stringify(kostik) + ")");
  const hashul = await api("/login", null, { key: "DDDDDDDDDDDDDDDD" });
  let st = await api("/poll", hashul.token);
  check(st.chain.count === 398 && st.queued === 5, "worker: chain 398 and the 5 CAT calls queued");
  await rank.locator("#chain-queue").screenshot({ path: "/tmp/cq-3-reading.png" });

  // The timer counts down like Torn does: no chain message while it matches the worker's own countdown.
  await rank.evaluate(() => {
    const el = document.querySelector(".chain-box-timeleft");
    let left = 275 - 2;
    window.__cd = setInterval(() => { left -= 1; el.textContent = "0" + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0"); }, 1000);
  });
  rank.sent.length = 0;
  await rank.waitForTimeout(4500);
  check(count(rank, "chain") === 0, "a normal countdown sends nothing (" + types(rank).join(",") + ")");
  await rank.evaluate(() => { clearInterval(window.__cd); document.querySelector(".chain-box-timeleft").textContent = "05:00"; });
  await rank.waitForTimeout(2600);
  check(count(rank, "chain") === 1, "timer jump of 3 s or more sends the chain once");

  rank.sent.length = 0;
  await rank.evaluate(() => {
    const b = document.querySelector('.call-button[data-cached-member-name="LockeCole"]');
    b.setAttribute("data-call-state", "other:Grimmire:aaaaaaaa-1111-2222-3333-444444444444:online");
  });
  await rank.waitForTimeout(2600);
  const callsMsg = rank.sent.find((m) => m.type === "calls");
  check(callsMsg && callsMsg.calls.length === 6 && callsMsg.calls.some((c) => c.caller === "Grimmire" && c.targetId === 3678388), "a new call sends the full call list");
  st = await api("/poll", hashul.token);
  check(st.queued === 6, "worker: Grimmire's call joined the queue");

  rank.sent.length = 0;
  await rank.evaluate(() => {
    const s = document.querySelector('li.enemy[data-cat-uid="3678388"] .status');
    s.classList.remove("okay", "ok"); s.classList.add("hospital", "not-ok"); s.textContent = "00:30:00";
  });
  await rank.waitForTimeout(2600);
  const tMsg = rank.sent.find((m) => m.type === "targets");
  check(tMsg && tMsg.targets.length === 1 && tMsg.targets[0].id === 3678388 && tMsg.targets[0].status === "Hospital", "only the enemy that changed is sent");

  rank.sent.length = 0;
  await rank.evaluate(() => {
    const box = document.querySelector(".cat-kf-list");
    const line = (thief, target) => `<div class="cat-kf-line"><span class="cat-kf-tag">HIT</span><b class="cat-kf-thief">${thief}</b> hit <b class="cat-kf-target">${target}</b><span class="cat-kf-meta"> · <span class="cat-kf-ago" data-ts="${Date.now()}">now</span></span></div>`;
    box.insertAdjacentHTML("afterbegin", line("Sk8trix", "OynxVale") + line("SomeEnemy", "Hashul"));
    const c = document.querySelector(".chain-box-center-stat"); c.textContent = "399";
  });
  await rank.waitForTimeout(2600);
  const hits = rank.sent.filter((m) => m.type === "hit");
  check(hits.length === 1 && hits[0].hitter === "Sk8trix" && hits[0].n === null && hits[0].target === "OynxVale", "fresh kill feed hit by our member sent, enemy's ignored");
  check(rank.sent.some((m) => m.type === "chain" && m.count === 399), "chain count going up is sent");
  check(rank.sent.every((m) => m.type !== "calls"), "unchanged calls are not sent again");

  out("--- 9. readers: chain view (saved page)");
  const chainHtml = FIX("war-chain.html").replace(/step=profile&amp;ID=50424/g, "step=profile&amp;ID=60000");
  const cv = await newPage(browser, { catKey: "DDDDDDDDDDDDDDDD", html: chainHtml, hash: "#/war/chain" });
  // Make hit #216 look like an enemy faction's hit: it must not be reported.
  await cv.evaluate(() => {
    const row = [...document.querySelectorAll(".chain-attacks-list li")].find((r) => r.querySelector(".attack-number").textContent === "#216");
    row.querySelector(".left-player a[href*='step=profile']").setAttribute("href", "https://www.torn.com/factions.php?step=profile&ID=51569");
  });
  await waitText(cv, /Accept/);
  check(await cv.evaluate(() => document.querySelector("#chain-queue").nextElementSibling.className === "chain-attacks-title"), "chain view: panel sits right above Recent attacks");
  await cv.click("text=Accept");
  const end = Date.now() + 10000;
  while (Date.now() < end && !cv.sent.some((m) => m.type === "hit")) await cv.waitForTimeout(250);
  await cv.waitForTimeout(2600); // page facts wait up to 2 s (shareJitterMs)
  check(count(cv, "calls") === 0 && count(cv, "targets") === 0, "chain view sends no calls and no targets (would wipe the list)");
  check(count(cv, "chain") === 1, "chain view still sends the chain box");
  const cvHits = cv.sent.filter((m) => m.type === "hit");
  const nums = cvHits.filter((m) => m.result === "hit").map((m) => m.n).sort();
  check(JSON.stringify(nums) === "[215,217]", "recent numbered hits by our faction sent, enemy row and old rows skipped (" + nums + ")");
  const lostHits = cvHits.filter((m) => m.result === "lost").map((m) => m.hitter).sort();
  check(JSON.stringify(lostHits) === '["Grimmire","NATENIGHTMARE"]', "failed attacks from the last 90 s sent as lost (" + lostHits + ")");

  out("--- 10. queue panel: cards and controls (saved player list page)");
  const cards = await newPage(browser, { catKey: "FFFFFFFFFFFFFFFF", html: FIX("war-rank.html") });
  // Torn's timer counts down every second.
  await cards.evaluate(() => {
    const el = document.querySelector(".chain-box-timeleft");
    let left = 275;
    setInterval(() => { left -= 1; el.textContent = "0" + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0"); }, 1000);
  });
  await cards.click("text=Accept");
  t = await waitText(cards, /Chain 398[\s\S]*5 in queue/);
  const cardTexts = () => cards.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-card")].map((c) => c.innerText.replace(/\s+/g, " ").trim()));
  let ct = await cardTexts();
  check(ct.length === 8 && /Take a spot/.test(ct[7]), "5 queued: 7 cards (5 filled, 2 open) plus the + slot (" + ct.length + ")");
  check(/^#399 /.test(ct[0]) && ct.filter((x) => /Open slot/.test(x)).length === 2, "cards numbered from the next chain hit, open slots after");
  check(ct.some((x) => /Hashul on TouchIfYouCan/.test(x)), "a CAT call shows as owner on target");
  check(/Chain 398/.test(t) && /left/.test(t), "chain bar with count and timer");
  const tA = await cards.locator(".cq-timer").innerText();
  await cards.waitForTimeout(2100);
  const tB = await cards.locator(".cq-timer").innerText();
  check(tA !== tB, "timer counts down on its own (" + tA + " to " + tB + ")");
  await cards.locator("#chain-queue").screenshot({ path: "/tmp/cq-4-cards.png" });

  const opts = await cards.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-card select")[0].options].map((o) => o.textContent));
  check(opts[0] === "Outside" && opts.length === 21 && opts.includes("LockeCole") && opts.some((o) => /\(Hospital\)/.test(o)), "leader dropdown: Outside + 20 enemies, unavailable ones marked");
  const firstOwner = (ct[0].match(/^#\d+ (\S+)/) || [])[1];
  const lockeId = await cards.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-card select")[0].options].find((o) => o.textContent === "LockeCole").value);
  await cards.locator("#chain-queue .cq-card select").first().selectOption(lockeId);
  await cards.waitForTimeout(800);
  ct = await cardTexts();
  check(new RegExp(firstOwner + " on LockeCole").test(ct[0]), "leader changes a card's target with the dropdown");

  await cards.locator("#chain-queue .cq-card").first().locator("button[title='Move down']").click();
  await cards.waitForTimeout(800);
  ct = await cardTexts();
  check(new RegExp("^#400 " + firstOwner).test(ct[1]), "Move down swaps the first two cards");

  await cards.click("text=Take a spot");
  await cards.waitForTimeout(800);
  ct = await cardTexts();
  check(ct.some((x) => /Cardy \(you\) on Outside/.test(x)), "+ adds your own card with Outside");

  await cards.fill("#chain-queue .cq-admin input", "Mate");
  await cards.click("text=Add to queue");
  await cards.waitForTimeout(800);
  ct = await cardTexts();
  check(ct.some((x) => /Mate on Outside/.test(x)), "leader adds a player by name");

  const mine = cards.locator("#chain-queue .cq-card", { hasText: "Cardy (you)" });
  await mine.locator("button.cq-x").click();
  check(/Remove\?/.test(await mine.locator("button.cq-x").innerText()), "remove asks for a second tap");
  await mine.locator("button.cq-x").click();
  await cards.waitForTimeout(800);
  ct = await cardTexts();
  check(!ct.some((x) => /Cardy/.test(x)), "second tap removes the card");

  // Drag and drop (desktop): last filled card onto the first one.
  const filled = cards.locator("#chain-queue .cq-card[draggable=true]");
  const lastOwner = ((await filled.last().innerText()).match(/#\d+\s+(\S+)/) || [])[1];
  await filled.last().dragTo(filled.first());
  await cards.waitForTimeout(800);
  ct = await cardTexts();
  check(new RegExp("^#399 " + lastOwner).test(ct[0]), "drag a card to the top (" + lastOwner + ")");

  // A live update must not close a dropdown someone is using.
  const mateApi = await api("/login", null, { key: "GGGGGGGGGGGGGGGG" });
  await cards.locator("#chain-queue .cq-card select").first().focus();
  const marker = await cards.evaluate(() => { const s = document.querySelector("#chain-queue .cq-card select"); s.dataset.mark = "1"; return true; });
  await api("/send", mateApi.token, { type: "join" });
  await cards.waitForTimeout(800);
  check(await cards.evaluate(() => document.querySelector("#chain-queue .cq-card select").dataset.mark === "1"), "panel waits while a dropdown is open");
  await cards.evaluate(() => document.activeElement.blur());
  await cards.waitForTimeout(500);
  check(!(await cards.evaluate(() => document.querySelector("#chain-queue .cq-card select").dataset.mark)), "and redraws right after");

  out("--- 11. member view, queue full");
  const mate = await newPage(browser, { catKey: "GGGGGGGGGGGGGGGG" });
  await mate.click("text=Accept");
  await waitText(mate, /Connected as Mate \(Member\)/);
  const mc = mate.locator("#chain-queue .cq-card", { hasText: "Mate (you)" }).first();
  check((await mate.locator("#chain-queue select").count()) === 0, "members get no target dropdown");
  check((await mc.locator("button.cq-x").count()) === 1, "a member can remove their own card");
  const other = mate.locator("#chain-queue .cq-card", { hasText: "TouchIfYouCan" });
  check((await other.locator("button").count()) === 0, "no buttons on other members' cards");
  const sel1 = await cards.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-card select")].length);
  for (let i = 0; i < 5; i++) await api("/send", mateApi.token, { type: "join" });
  t = await waitText(mate, /Queue full/);
  check(/Queue full/.test(t) && /Take a spot/.test(t), "10 or more: Queue full card, + still there");
  check((await mate.locator("#chain-queue .cq-eta").count()) === 0, "no time estimates when full");
  await mate.locator("#chain-queue").screenshot({ path: "/tmp/cq-5-member.png" });

  out("--- 12. alerts: flicker at 1:10, beeps, red at 0:30, mute");
  const al = await newPage(browser, { catKey: "HHHHHHHHHHHHHHHH", audio: true });
  await al.click("text=Accept");
  await waitText(al, /Connected as Alerty/);
  check((await al.locator("#chain-queue .cq-sound").innerText()) === "🔊", "sound button shows sound on by default");
  const alertyApi = await api("/login", null, { key: "HHHHHHHHHHHHHHHH" });
  const buddy = await api("/login", null, { key: "IIIIIIIIIIIIIIII" });
  await api("/send", alertyApi.token, { type: "join" });
  await api("/send", buddy.token, { type: "join" });
  await api("/send", buddy.token, { type: "chain", count: 100, timer: 75 });
  await waitText(al, /2 in queue/);
  const beeps = () => al.evaluate(() => window.__tones.filter((f) => f === 1320).length);
  const alarms = () => al.evaluate(() => window.__tones.filter((f) => f === 330).length / 2);
  const turnOn = (i) => al.evaluate((i) => { const e = document.querySelector('#chain-queue .cq-card[data-i="' + i + '"]'); return !!e && e.classList.contains("cq-turn"); }, i);
  const risk = () => al.evaluate(() => document.querySelector("#chain-queue").classList.contains("cq-risk"));
  const firstText = () => al.locator('#chain-queue .cq-card[data-i="0"]').innerText();
  async function waitFor(fn, ms = 10000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await al.waitForTimeout(200); } return false; }
  check(/Alerty \(you\)/.test(await firstText()) && !(await turnOn(0)) && (await beeps()) === 0, "before 1:10: no flicker, no sound");
  check(await waitFor(() => turnOn(0)), "at 1:10 the next card flickers");
  await al.waitForTimeout(400);
  check((await beeps()) === 1, "owner hears a beep at 1:10 (" + (await beeps()) + ")");
  check(!(await turnOn(1)) && !(await risk()), "only the next card flickers, panel not red yet");
  await al.locator("#chain-queue").screenshot({ path: "/tmp/cq-6-flicker.png" });
  await al.waitForTimeout(10500);
  check((await beeps()) === 2, "beep repeats every 10 s until the hit (" + (await beeps()) + ")");

  await api("/send", buddy.token, { type: "chain", count: 100, timer: 33 });
  check(await waitFor(risk, 8000), "at 0:30 with no hit the whole panel flashes red");
  await al.waitForTimeout(400);
  check((await alarms()) === 1, "everyone hears one alarm at 0:30");
  const beepsAtRisk = await beeps();
  await al.waitForTimeout(2500);
  check((await alarms()) === 1 && (await beeps()) === beepsAtRisk, "alarm plays once, beeps stop at 0:30");
  check(await turnOn(0), "card still flickers while red");
  await al.locator("#chain-queue").screenshot({ path: "/tmp/cq-7-red.png" });

  // Buddy hits after 1:00: a missed turn for Alerty. She stays first and keeps flickering.
  await api("/send", buddy.token, { type: "chain", count: 101, timer: 300 });
  await api("/send", buddy.token, { type: "hit", n: 101, hitter: "Buddy", target: "Someone", result: "hit" });
  check(await waitFor(async () => !(await risk())), "a hit stops the red flash");
  await al.waitForTimeout(6500);
  const ft = await firstText();
  check(/Alerty \(you\)/.test(ft) && /taken by Buddy/i.test(ft), "missed turn: owner stays first, taken by Buddy (" + ft.replace(/\s+/g, " ") + ")");
  check(await turnOn(0), "missed turn: card keeps flickering at 5:00");

  // Someone else's turn: everyone sees the flicker, only the owner hears it.
  let sv = await api("/poll", alertyApi.token);
  await api("/send", alertyApi.token, { type: "leave", slotId: sv.slots.find((c) => c.owner === "Alerty").id });
  await api("/send", buddy.token, { type: "chain", count: 101, timer: 72 });
  await waitText(al, /1 in queue/);
  check(/Buddy/.test(await firstText()) && (await waitFor(() => turnOn(0))), "Buddy's turn: Alerty sees his card flicker");
  const b0 = await beeps();
  await al.waitForTimeout(2500);
  check((await beeps()) === b0, "no beep for someone else's turn");

  // Nobody queued at 1:10: everyone hears it.
  sv = await api("/poll", buddy.token);
  await api("/send", buddy.token, { type: "leave", slotId: sv.slots.find((c) => c.owner === "Buddy").id });
  await waitText(al, /Outside hit needed/);
  check(await waitFor(async () => (await beeps()) === b0 + 1, 4000), "Outside hit needed at 1:10: everyone hears the beep");

  // Mute: saved for this member, no more sounds.
  await al.click("#chain-queue .cq-sound");
  check((await al.locator("#chain-queue .cq-sound").innerText()) === "🔇" && (await al.evaluate(() => window.GM_getValue("cq_sound"))) === false, "mute saved for this member");
  const a0 = await alarms();
  await api("/send", buddy.token, { type: "chain", count: 101, timer: 31 });
  check(await waitFor(risk, 6000), "muted: red flash still shows");
  await al.waitForTimeout(1500);
  check((await alarms()) === a0, "muted: no alarm sound");
  await al.click("#chain-queue .cq-head");
  check(await risk(), "collapsed panel still flashes red");
  await al.click("#chain-queue .cq-head");
  await api("/send", buddy.token, { type: "chain", count: 102, timer: 300 });
  check(await waitFor(async () => !(await risk()) && !(await turnOn(0))), "next hit: all calm again");

  out("--- 13. v0.6.0: sound test, target tags");
  await al.click("text=Settings");
  await waitText(al, /Sound test/);
  const tones0 = await al.evaluate(() => window.__tones.length);
  await al.click("#chain-queue .cq-test-beep");
  await al.waitForTimeout(400);
  const bt = await al.evaluate((n) => window.__tones.slice(n), tones0);
  check(bt.includes(1320), "Test beep plays the 1:10 beep, even when muted (" + bt + ")");
  await al.click("#chain-queue .cq-test-alarm");
  await al.waitForTimeout(400);
  check((await al.evaluate((n) => window.__tones.slice(n).filter((f) => f === 330).length, tones0)) === 2, "Test alarm plays the 0:30 alarm");
  await al.click("text=Close Settings");

  // Buddy's target goes to hospital: the card keeps its target and shows a tag with the time left.
  await api("/send", buddy.token, { type: "targets", targets: [{ id: 4436707, status: "Okay", name: "OynxVale" }] });
  await api("/send", alertyApi.token, { type: "admin", action: "add", owner: "Buddy", target: { id: 4436707, name: "OynxVale" } });
  await api("/send", buddy.token, { type: "targets", targets: [{ id: 4436707, status: "Hospital", outIn: 754 }] });
  t = await waitText(al, /hospitalized/);
  const bc = al.locator("#chain-queue .cq-card", { hasText: "Buddy" }).first();
  const bct = (await bc.innerText()).replace(/\s+/g, " ");
  check(/Buddy on OynxVale/.test(bct) && /hospitalized, out in 12:3\d/.test(bct), "target in hospital: same target, tag with time left (" + bct + ")");
  check(!/switched/i.test(t), "no SWITCHED tag anymore");
  await api("/send", buddy.token, { type: "targets", targets: [{ id: 4436707, status: "Abroad" }] });
  t = await waitText(al, /target abroad/);
  check(/Buddy on OynxVale/.test(t) && /target abroad/.test(t), "target abroad: same target, warning tag");
  await al.locator("#chain-queue").screenshot({ path: "/tmp/cq-8-tags.png" });

  out("--- 14. v0.7.0: usage in Settings, page health warning, no repeat reports, daily limit");
  // Faction 95000: Watchy (Leader) and Pal (Member), both on the saved player list page.
  const wy = await newPage(browser, { catKey: "JJJJJJJJJJJJJJJJ", html: FIX("war-rank.html") });
  await wy.click("text=Accept");
  await waitText(wy, /Chain 398[\s\S]*5 in queue/);
  await wy.click("text=Settings");
  t = await waitText(wy, /Server usage today/);
  check(/Server requests\s*[\d,]+ \/ 100,000/.test(t) && /Queue room requests/.test(t) && /Storage writes/.test(t), "Settings shows today's server usage against the free plan");
  check(/Resets at \d\d:\d\d your time/.test(t) && /At this pace/.test(t), "usage: reset time and pace");
  check((await wy.locator("#chain-queue .cq-uchart .cq-ucol").count()) === 24, "usage: one bar per hour");
  const used = Number(((t.match(/Queue room requests\s*([\d,]+)/) || [])[1] || "0").replace(/,/g, ""));
  check(used > 0, "usage counts this faction's requests (" + used + ")");
  await wy.locator("#chain-queue").screenshot({ path: "/tmp/cq-9-usage.png" });
  await wy.click("text=Close Settings");

  // CAT's Call buttons disappear (layout change): after 10 s, leaders see a warning.
  await wy.evaluate(() => document.querySelectorAll(".call-button").forEach((b) => b.remove()));
  t = await waitText(wy, /can't read/, 20000);
  check(/Chain Queue can't read: CAT's Call buttons \(seen by Watchy, just now\)/.test(t), "leader sees which page part is missing and who saw it (" + ((t.match(/can't read[^\n]*/) || [""])[0] || t.slice(0, 300)) + ")");
  check(/5 in queue/.test(t), "the queue is not wiped when the Call buttons disappear");
  await wy.locator("#chain-queue").screenshot({ path: "/tmp/cq-10-health.png" });

  // A second member whose page has the buttons: skips calls and enemies the worker already knows,
  // and clears the warning (it was only Watchy's page).
  const pal = await newPage(browser, { catKey: "KKKKKKKKKKKKKKKK", html: FIX("war-rank.html") });
  await pal.click("text=Accept");
  await waitText(pal, /5 in queue/);
  check(!/can't read/.test(await seen(pal)), "members do not see the warning");
  t = await waitText(wy, /^(?![\s\S]*can't read)/, 25000);
  check(!/can't read/.test(t), "warning clears when a member's page has the part");
  check(count(pal, "calls") === 0 && count(pal, "targets") === 0, "second member skips calls and enemies the worker already knows (" + types(pal).join(",") + ")");

  // Cloudflare's free plan used up: the panel says so and when it comes back.
  pal.limit = true;
  await pal.evaluate(() => { const b = document.querySelector('.call-button[data-call-state^="other"]'); b && b.setAttribute("data-call-state", "none:locked"); });
  t = await waitText(pal, /used up for today/, 15000);
  check(/free server is used up for today\. It comes back at \d\d:\d\d \(your time\)/.test(t), "daily limit: clear message with the time it comes back");
  await pal.locator("#chain-queue").screenshot({ path: "/tmp/cq-11-limit.png" });
  await pal.close();

  out("--- 15. v0.8.0: chain mode (no war), bonus numbers, copy queue, Who's on, war switch");
  // Faction 97000: Chainy (Leader), Mo and Pip (Members). The saved chain view with CAT's war parts taken out.
  const NOWAR = ["#cat-bonus-claim-row", "#cat-war-status-bar", ".call-button", "li.enemy", ".cat-kf-line"];
  const stripWar = (pg) => pg.evaluate((qs) => qs.forEach((q) => document.querySelectorAll(q).forEach((e) => e.remove())), NOWAR);
  const ch = await newPage(browser, { catKey: "LLLLLLLLLLLLLLLL", html: FIX("war-chain.html"), hash: "#/war/chain" });
  await stripWar(ch);
  t = await waitText(ch, /Accept/);
  check(/deleted after 12 h with no chain activity/.test(t) && /faction chains and wars/.test(t), "consent text no longer talks about wars only");
  await ch.click("text=Accept");
  t = await waitText(ch, /Chain 217/);
  check(/⛓️ Chain/.test(t) && /Mode: chain/.test(t), "no war on the page: chain mode label in the header");
  check(/no war on page/.test(t), "readers see no war");
  check(/Next bonus 250/.test(t) && !/unclaimed/.test(t), "next bonus from Torn's bonus list, no claim text");
  // Chain goes to 248: the next three cards are #249, #250 (bonus), #251.
  await ch.evaluate(() => { document.querySelector(".chain-box-center-stat").textContent = "248"; });
  await waitText(ch, /Chain 248/);
  await ch.waitForTimeout(7000); // the 31 jumped hits settle (hit wait)
  const mo = await api("/login", null, { key: "NNNNNNNNNNNNNNNN" });
  const pip = await api("/login", null, { key: "OOOOOOOOOOOOOOOO" });
  await api("/send", mo.token, { type: "join" });
  await api("/send", pip.token, { type: "join" });
  await ch.click("#chain-queue .cq-plus");
  t = await waitText(ch, /3 in queue/);
  const pipCard = (await ch.locator("#chain-queue .cq-card", { hasText: "Pip" }).first().innerText()).replace(/\s+/g, " ");
  check(/#250/.test(pipCard) && /Bonus/i.test(pipCard), "the card on bonus #250 gets the bonus style, no claim needed (" + pipCard + ")");
  check((await ch.locator("#chain-queue .cq-card select").count()) === 0, "chain mode: no enemy target picker (everything is Outside)");
  check((await ch.locator('#chain-queue .cq-card[draggable="true"]').count()) === 3, "chain mode: Chainy can still reorder (drag)");

  // Copy queue: one line, names and hit numbers.
  await ch.evaluate(() => { window.GM_setClipboard = (x) => { window.__clip = x; }; });
  await ch.click("#chain-queue .cq-copy-btn");
  await ch.waitForTimeout(300);
  const clip = await ch.evaluate(() => window.__clip);
  check(clip === "Mo (#249), Pip (#250), Chainy (#251)", "Copy queue puts one line on the clipboard (" + clip + ")");
  t = await waitText(ch, /Queue copied/);
  check(/Queue copied\. Paste it in faction chat\./.test(t), "copy confirmation");
  // A device that refuses copying: the line shows selected, to copy by hand.
  await ch.evaluate(() => {
    delete window.GM_setClipboard;
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("no")) }, configurable: true });
  });
  await ch.click("#chain-queue .cq-copy-btn");
  await ch.waitForTimeout(300);
  const boxed = await ch.evaluate(() => { const i = document.querySelector("#chain-queue .cq-copy-line"); return i ? i.value : null; });
  check(boxed === "Mo (#249), Pip (#250), Chainy (#251)", "copy blocked: the line shows in a box to copy by hand");
  await ch.locator("#chain-queue").screenshot({ path: "/tmp/cq-12-chainmode.png" });
  await ch.click("#chain-queue .cq-head");
  await ch.click("#chain-queue .cq-head");

  // Who's on: Chainy (Full control) sees who has the panel open. Mo opens his panel.
  t = await waitText(ch, /Who's on \(1\)/);
  check(/Who's on \(1\)/.test(t) && /Chainy/.test(t), "Who's on lists Chainy");
  const moPage = await newPage(browser, { catKey: "NNNNNNNNNNNNNNNN", html: FIX("war-chain.html"), hash: "#/war/chain" });
  await stripWar(moPage);
  await moPage.click("text=Accept");
  await waitText(moPage, /3 in queue/);
  t = await waitText(ch, /Who's on \(2\)/);
  check(/Who's on \(2\)/.test(t) && /Mo/.test(t), "Mo opens the panel: Chainy sees him in Who's on right away");
  check(!/Who's on/.test(await seen(moPage)), "members do not see Who's on");
  check((await moPage.locator("#chain-queue .cq-copy-btn").count()) === 1, "members have the Copy queue button");
  await ch.click("#chain-queue .cq-online-head");
  t = await seen(ch);
  check(/Who's on \(2\)/.test(t) && /show/.test(t) && !(await ch.locator("#chain-queue .cq-online-list").count()), "Who's on can be hidden");
  await ch.click("#chain-queue .cq-online-head");
  await ch.waitForTimeout(12000);
  check(!/can't read/.test(await seen(ch)), "chain mode: no false warning about CAT parts");

  // A war starts: CAT's bonus row shows up. Everyone switches to war mode, the queue stays.
  await ch.evaluate(() => {
    const row = document.createElement("div");
    row.id = "cat-bonus-claim-row";
    row.textContent = "Next bonus (250): unclaimed [claim]";
    document.querySelector(".chain-box-center-stat").after(row);
  });
  t = await waitText(moPage, /⚔️ War/);
  check(/⚔️ War/.test(t), "war on Chainy's page: Mo's panel switches to war mode too");
  check(/Mo \(you\)[\s\S]*Pip[\s\S]*Chainy/.test(t) && /3 in queue/.test(t), "the queue stays as it was");
  t = await waitText(ch, /unclaimed/);
  check(/Next bonus 250: unclaimed/.test(t), "war mode: bonus from CAT again");
  // One page loses CAT's parts during a war: no switch back (others said war recently).
  await stripWar(ch);
  await ch.waitForTimeout(13000);
  check(/⚔️ War/.test(await text(moPage)), "one page without CAT does not end the war for everyone");
  await moPage.close();
  await ch.close();

  await browser.close();
  out(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
})();
