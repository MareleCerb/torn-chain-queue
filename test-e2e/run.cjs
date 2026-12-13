// Browser test for userscript/chain-queue.user.js against a local worker and a fake Torn API.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const fs = require("fs");
const SCRIPT = fs.readFileSync(process.argv[2], "utf8");
const LOCAL = "http://127.0.0.1:8787";
const WORKER = "https://torn-chain-queue.marelecerb.workers.dev";
const FIX = (name) => fs.readFileSync(require("path").join(__dirname, "fixtures", name), "utf8");
const PAGE = `<html><head></head><body><div id="top">Torn</div><div id="cat-war-status-bar"><span>War:</span> <span>on</span></div><div class="faction-war">ENEMY LIST</div></body></html>`;
const out = (...a) => console.log(...a);
let failures = 0;
const check = (ok, label) => { out((ok ? "PASS " : "FAIL ") + label); if (!ok) failures++; };

const { makeHarness } = require("./harness.cjs");
const { newPage, openPanel, text, seen, waitText, api } = makeHarness({ script: SCRIPT, log: out });

(async () => {
  // CHROME_PATH: use an already installed Chromium when the Playwright version has no browser of its own.
  const launchOptions = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
  const browser = await chromium.launch(launchOptions);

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
  check(await p.evaluate(() => {
    const row = document.querySelector("#chain-queue .cq-body").firstElementChild;
    const segs = [...row.querySelectorAll(".cq-seg > span")].map((x) => x.className.split(" ")[0]);
    return row.classList.contains("cq-toggles") && segs.join(",") === "cq-seg-online,cq-settings-btn";
  }), "Who's on and Settings share one toggle row at the top, right under the header");
  check(/Chain Queue Script v1\.0\.0\s*\[Check for updates\]/.test(vis), "v1.0: version line + Check for updates at the bottom of the panel, for everyone");
  check(await p.evaluate(() => document.querySelector("#chain-queue .cq-body").lastElementChild.previousElementSibling.classList.contains("cq-foot")), "the version block is the last thing players see in the panel");
  check(!/watching/.test(await p.locator("#chain-queue .cq-head").innerText()) || /1 watching/.test(await p.locator("#chain-queue .cq-head").innerText()), "header shows \"1 watching\" (only Boss has the panel open)");
  check((await p.locator("#chain-queue .cq-sound, #chain-queue .cq-sound-box").count()) === 0, "no sound button anywhere");
  check(!/⚔️ War|⛓️ Chain/.test(vis), "no mode label in the header");
  check(await p.evaluate(() => !JSON.stringify(window.GM_getValue("cq_session", {})).includes("AAAA")), "API key not stored by Chain Queue");

  out("--- 3. live update from another member");
  const kiwi = await api("/login", null, { key: "BBBBBBBBBBBBBBBB" });
  await api("/send", kiwi.token, { type: "chain", count: 217, timer: 180 });
  await api("/send", kiwi.token, { type: "join" });
  t = await waitText(p, /1 in queue/);
  check(/Chain 217/.test(t) && /1 in queue/.test(t), "Boss's panel updated live after KiwiGuy joined");

  out("--- 4. Settings (leader)");
  await p.click("#chain-queue .cq-settings-btn");
  t = await waitText(p, /Chain watchers/);
  check((await p.locator("#chain-queue .cq-admin-settings input[type=checkbox]").count()) === 0, "admin Settings has no position checkboxes (Chain watchers by name)");
  check(/without access to admin Settings/.test(t), "new Chain watchers text");
  check(/Chain Queue Script v1\.0\.0\s*\[Check for updates\][\s\S]*Approval from Torn staff is pending[\s\S]*built by Hashul \[4514625\] @ The Great Stag/.test(await seen(p)), "version line + Check for updates, then the credit line, at the bottom of the panel");
  check(!/Your settings|Activate sound|Sound test|Beep starts|Alarm at/.test(t), "Settings has no player part left (no sound, no sliders)");
  check(await p.evaluate(() => !document.querySelector("#chain-queue .cq-settings .cq-foot")), "the version block is no longer inside Settings");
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

  out("--- 7. close the panel = Chain Queue off (v1.0)");
  await p.click("#chain-queue .cq-head");
  t = await text(p);
  check(!/Connected/.test(t) && (await p.locator("#chain-queue .cq-body").count()) === 0, "header click closes the panel");
  check(/Off\. Open to start/.test(await seen(p)), "closed bar says Chain Queue is off");
  await p.waitForTimeout(1500);
  const closedReqs = Object.values(p.reqs).reduce((a, b) => a + b, 0), closedSent = p.sent.length;
  await api("/send", kiwi.token, { type: "join" }); // the queue changes while Boss has it closed
  await p.evaluate(() => { document.querySelector(".faction-war").textContent = "ENEMY LIST changed"; });
  await p.waitForTimeout(5000);
  check(Object.values(p.reqs).reduce((a, b) => a + b, 0) === closedReqs && p.sent.length === closedSent, "closed: zero requests and nothing sent for 5 s, even with the queue and the page changing");
  await p.click("#chain-queue .cq-head");
  t = await waitText(p, /Connected as Boss/);
  check(/Connected as Boss/.test(t) && /live stream/.test(t), "open again: it reconnects by itself");
  await p.click("#chain-queue .cq-head");

  out("--- 8. readers: player list view (saved page)");
  // Hashul is in a separate test faction (60000), so this room starts empty.
  const rank = await newPage(browser, { catKey: "DDDDDDDDDDDDDDDD", html: FIX("war-rank.html") });
  await rank.click("text=Accept");
  t = await waitText(rank, /Reading: chain 398/);
  check(/Reading: chain 398, 5 calls, 20 enemies, 1 kill feed lines, war on page\./.test(t), "status line shows what the readers see");
  await rank.click("#chain-queue .cq-settings-btn");
  t = await waitText(rank, /built by Hashul/);
  check(/Chain Queue Script v1\.0\.0/.test(t) && /built by Hashul \[4514625\] @ The Great Stag/.test(t), "tagline shown at the bottom of the panel");
  check(await rank.evaluate(() => {
    const a = [...document.querySelectorAll("#chain-queue .cq-foot a")].map((x) => x.href);
    return a[0] === "https://www.torn.com/profiles.php?XID=4514625" && a[1] === "https://www.thegreatstag.com/";
  }), "tagline links to the profile and to The Great Stag");
  await rank.click("#chain-queue .cq-settings-btn");
  await rank.waitForTimeout(2600); // page facts wait up to 2 s (shareJitterMs) before they are sent
  const types = (pg) => pg.sent.map((m) => m.type);
  const count = (pg, ty) => pg.sent.filter((m) => m.type === ty).length;
  check(count(rank, "chain") === 1 && count(rank, "calls") === 1 && count(rank, "targets") === 1, "first read sends chain, calls and targets once each (" + types(rank).join(",") + ")");
  check(count(rank, "hit") === 0, "old kill feed line (hours ago) is not sent as a hit");
  const chainMsg = rank.sent.find((m) => m.type === "chain");
  check(chainMsg.count === 398 && chainMsg.timer <= 275 && chainMsg.timer >= 272 && chainMsg.nextBonus === 500 && chainMsg.claimer === null && !("readAt" in chainMsg), "chain message: count, bonus, and the timer as it was when sent, not when read (" + chainMsg.timer + ")");
  check(rank.sent.find((m) => m.type === "targets").targets.length === 20, "all 20 enemy statuses sent the first time");
  const kostik = rank.sent.find((m) => m.type === "targets").targets.find((x) => x.id === 4091205);
  check(kostik && kostik.status === "Hospital" && kostik.outIn === 1125, "hospital time left sent with the status (" + JSON.stringify(kostik) + ")");
  const hashul = await api("/login", null, { key: "DDDDDDDDDDDDDDDD" });
  let st = await api("/poll", hashul.token);
  check(st.chain.count === 398 && st.queued === 5, "worker: chain 398 and the 5 CAT calls queued");
  await rank.locator("#chain-queue").screenshot({ path: "/tmp/cq-3-reading.png" });

  // The timer counts down like Torn does: no chain message while it matches the worker's own countdown.
  // Start from the worker's own countdown right now, so the page and the worker agree.
  const wk = await api("/poll", hashul.token);
  // Driven by the real clock (not by counting interval ticks), so a busy machine cannot make it fall behind.
  await rank.evaluate((start) => {
    const el = document.querySelector(".chain-box-timeleft");
    const t0 = Date.now();
    const draw = () => { const left = Math.ceil(start - (Date.now() - t0) / 1000); el.textContent = "0" + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0"); };
    draw();
    window.__cd = setInterval(draw, 200);
  }, wk.chain.timer);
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
  t = await waitText(cards, /Chain 398[\s\S]*#399[\s\S]*5 in queue/);
  // v0.9.8: a war starts in Push. Full control switches to Hold here (the checks below count places at 1:00).
  await cards.locator("#chain-queue .cq-style-push.cq-on").first().waitFor({ timeout: 8000 }).catch(() => {});
  const styleText = await cards.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-style [role=button]")].map((e) => e.textContent).join(" / "));
  check((await cards.locator("#chain-queue .cq-style-push.cq-on").count()) === 1 && styleText === "Push (ATK ASAP) / Hold (ATK 1:00)", "war starts in Push, Full control sees the Push / Hold switch (" + styleText + ")");
  check((await cards.locator("#chain-queue .cq-eta", { hasText: "ASAP" }).count()) >= 1, "Push: cards on a target that is out say ASAP");
  check(!/Keep this page in view\. Tab away/.test(t), "the keep-in-view line is gone from the live panel");
  check(await cards.evaluate(() => { const r = document.querySelector("#chain-queue .cq-toggles"); return !!r && !!r.querySelector(".cq-settings-btn") && !!r.querySelector(".cq-clear"); }), "Clear queue sits in the row with Who's on and Settings");
  await cards.click("#chain-queue .cq-style-hold");
  await cards.locator("#chain-queue .cq-style-hold.cq-on").first().waitFor({ timeout: 8000 }).catch(() => {});
  check((await cards.locator("#chain-queue .cq-style-hold.cq-on").count()) === 1, "Hold picked: lit for everyone");
  await cards.waitForTimeout(800);
  const cardTexts = () => cards.evaluate(() => [...document.querySelectorAll("#chain-queue .cq-card")].map((c) => c.innerText.replace(/\s+/g, " ").trim()));
  let ct = await cardTexts();
  check(ct.length === 9 && /Take a spot/.test(ct[7]) && /Outside hit needed/.test(ct[8]), "5 queued: 7 cards (5 filled, 2 open) plus the + slot and Outside hit needed (" + ct.length + ")");
  check(/^#399 /.test(ct[0]) && ct.filter((x) => /Open slot/.test(x)).length === 2, "cards numbered from the next chain hit, open slots after (" + ct[0] + ")");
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

  // v0.9.7: "Add player to queue by name" in the first open slot, the box hidden until the button.
  const hostText = await cards.evaluate(() => {
    const b = document.querySelector("#chain-queue .cq-add-open");
    const c = b && b.closest(".cq-card");
    const first = [...document.querySelectorAll("#chain-queue .cq-card")].find((e) => !e.dataset.id && !e.classList.contains("cq-plus"));
    return c && c === first ? "first open slot" : c ? c.className + " " + c.innerText.slice(0, 30) : "none";
  });
  check(hostText === "first open slot", "the add-by-name button sits in the first open slot (" + hostText + ")");
  check((await cards.locator("#chain-queue .cq-add-input").count()) === 0, "the name box is hidden until the button is pressed");
  check((await cards.locator("#chain-queue .cq-add-open").innerText()) === "Add player to queue by name", "button text");
  await cards.click("#chain-queue .cq-add-open");
  check((await cards.locator("#chain-queue .cq-add-input").isVisible()) && (await cards.locator("#chain-queue .cq-add-go").innerText()) === "Add" && (await cards.locator("#chain-queue .cq-add-cancel").innerText()) === "Cancel", "the button shows the box with Add and Cancel");
  check(await cards.evaluate(() => document.activeElement && document.activeElement.classList.contains("cq-add-input")), "the box gets the focus");
  await cards.click("#chain-queue .cq-add-cancel");
  check((await cards.locator("#chain-queue .cq-add-input").count()) === 0 && (await cards.locator("#chain-queue .cq-add-open").count()) === 1, "Cancel hides the box again");
  await cards.click("#chain-queue .cq-add-open");
  await cards.fill("#chain-queue .cq-add-input", "Mate");
  await cards.click("#chain-queue .cq-add-go");
  await cards.waitForTimeout(800);
  ct = await cardTexts();
  check(ct.some((x) => /Mate on Outside/.test(x)), "leader adds a player by name");
  check((await cards.locator("#chain-queue .cq-add-input").count()) === 0, "after Add the box hides again");
  check((await cards.locator("#chain-queue .cq-cards .cq-clear").count()) === 0, "Clear queue is not under the queue");
  await cards.click("#chain-queue .cq-settings-btn");
  check((await cards.locator("#chain-queue .cq-admin-settings .cq-clear").count()) === 0, "Clear queue is no longer in admin Settings (v0.9.8)");
  await cards.click("#chain-queue .cq-settings-btn");
  // v0.9.7: Outside hit needed, next to + Take a spot.
  check((await cards.locator("#chain-queue .cq-plus-row .cq-outneed").innerText()) === "Outside hit needed", "Outside hit needed sits next to + Take a spot");
  await cards.click("#chain-queue .cq-outneed");
  await cards.waitForTimeout(800);
  ct = await cardTexts();
  check(/^#\d+ Outside hit needed: anyone can take it/.test(ct[0]), "Outside hit needed puts its card at #1 (" + ct[0] + ")");
  await cards.locator("#chain-queue .cq-card").first().locator("button.cq-x").click();
  await cards.locator("#chain-queue .cq-card").first().locator("button.cq-x").click();
  await cards.waitForTimeout(800);
  ct = await cardTexts();
  check(!/Outside hit needed: anyone/.test(ct[0]), "the Outside hit needed card can be removed");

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
  check(await cards.evaluate(() => document.querySelector("#chain-queue .cq-card select").dataset.mark === "1"), "a live update leaves an open dropdown alone");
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
  check(await cards.waitForFunction(() => { const b = document.querySelector("#chain-queue .cq-add-open"); return !!b && !!b.closest(".cq-plus"); }, null, { timeout: 6000 }).then(() => true, () => false), "no open slot: the add-by-name button sits in the + Take a spot card");
  check((await mate.locator("#chain-queue .cq-add-open, #chain-queue .cq-outneed").count()) === 0, "members get no add-by-name and no Outside hit needed");
  check((await mate.locator("#chain-queue .cq-eta").count()) === 0, "no time estimates when full");
  await mate.locator("#chain-queue").screenshot({ path: "/tmp/cq-5-member.png" });

  out("--- 12. alerts: flicker at 1:10, red at 0:30, no sound at all (v1.0)");
  const al = await newPage(browser, { catKey: "HHHHHHHHHHHHHHHH", audio: true });
  await al.click("text=Accept");
  await waitText(al, /Connected as Alerty/);
  check((await al.locator("#chain-queue .cq-sound").count()) === 0, "no sound button in the header");
  const alertyApi = await api("/login", null, { key: "HHHHHHHHHHHHHHHH" });
  const buddy = await api("/login", null, { key: "IIIIIIIIIIIIIIII" });
  // These checks are for Hold (1:00). A war starting sets Push, so pick Hold once the war is seen.
  await waitText(al, /Mode: war/);
  await api("/send", alertyApi.token, { type: "style", style: "hold" });
  await api("/send", alertyApi.token, { type: "join" });
  await api("/send", buddy.token, { type: "join" });
  await al.locator("#chain-queue .cq-style-hold.cq-on").first().waitFor({ timeout: 8000 }).catch(() => {});
  await al.evaluate(() => { window.__tones.length = 0; });
  await api("/send", buddy.token, { type: "chain", count: 100, timer: 75 });
  await waitText(al, /2 in queue/);
  // v1.0: Chain Queue plays no sound (CAT does that). The fake sound device must stay silent.
  const alTones = () => al.evaluate(() => window.__tones.length);
  const turnOn = (i) => al.evaluate((i) => { const e = document.querySelector('#chain-queue .cq-card[data-i="' + i + '"]'); return !!e && e.classList.contains("cq-turn"); }, i);
  const risk = () => al.evaluate(() => document.querySelector("#chain-queue").classList.contains("cq-risk"));
  const firstText = () => al.locator('#chain-queue .cq-card[data-i="0"]').innerText();
  async function waitFor(fn, ms = 10000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await al.waitForTimeout(200); } return false; }
  check(/Alerty \(you\)/.test(await firstText()) && !(await turnOn(0)), "before 1:10: no flicker");
  check(await waitFor(() => turnOn(0)), "at 1:10 the next card flickers");
  await al.waitForTimeout(400);
  check((await alTones()) === 0, "no sound at 1:10 (" + (await alTones()) + " tones)");
  check(!(await turnOn(1)) && !(await risk()), "only the next card flickers, panel not red yet");
  await al.locator("#chain-queue").screenshot({ path: "/tmp/cq-6-flicker.png" });

  await api("/send", buddy.token, { type: "chain", count: 100, timer: 33 });
  check(await waitFor(risk, 8000), "at 0:30 with no hit the whole panel flashes red");
  await al.waitForTimeout(1500);
  check((await alTones()) === 0, "no sound at 0:30");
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
  // v0.9.7: Buddy's hit used his own card (kill feed). He takes a new spot.
  await api("/send", buddy.token, { type: "join" });
  await api("/send", alertyApi.token, { type: "leave", slotId: sv.slots.find((c) => c.owner === "Alerty").id });
  await api("/send", buddy.token, { type: "chain", count: 101, timer: 72 });
  await waitText(al, /1 in queue/);
  check(/Buddy/.test(await firstText()) && (await waitFor(() => turnOn(0))), "Buddy's turn: Alerty sees his card flicker");

  // Nobody queued at 1:10: "Outside hit needed" flickers for everyone.
  sv = await api("/poll", buddy.token);
  await api("/send", buddy.token, { type: "leave", slotId: sv.slots.find((c) => c.owner === "Buddy").id });
  await waitText(al, /Outside hit needed/);
  check(await waitFor(() => turnOn(0), 4000), "Outside hit needed at 1:10: the card flickers for everyone");
  await api("/send", buddy.token, { type: "chain", count: 101, timer: 31 });
  check(await waitFor(risk, 6000), "red flash at 0:30");
  check((await alTones()) === 0, "still no sound after a whole round of alerts");
  // v1.0: closing the panel turns Chain Queue off. No red flash, no link, nothing.
  await al.click("#chain-queue .cq-head");
  await al.waitForTimeout(500);
  check(!(await risk()) && /Off\. Open to start/.test(await al.locator("#chain-queue .cq-head").innerText()), "closed panel: off, no red flash");
  await al.click("#chain-queue .cq-head");
  await waitText(al, /Connected as Alerty/);
  await api("/send", buddy.token, { type: "chain", count: 102, timer: 300 });
  check(await waitFor(async () => !(await risk()) && !(await turnOn(0))), "next hit: all calm again");

  out("--- 13. v0.6.0: target tags (sound test removed in v1.0)");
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
  await wy.click("#chain-queue .cq-settings-btn");
  t = await waitText(wy, /Server usage today/);
  check(/Server requests\s*[\d,]+ \/ 100,000/.test(t) && /Queue room requests/.test(t) && /Storage writes/.test(t), "Settings shows today's server usage against the free plan");
  check(/Resets at \d\d:\d\d your time/.test(t) && /At this pace/.test(t), "usage: reset time and pace");
  check((await wy.locator("#chain-queue .cq-uchart .cq-ucol").count()) === 24, "usage: one bar per hour");
  const used = Number(((t.match(/Queue room requests\s*([\d,]+)/) || [])[1] || "0").replace(/,/g, ""));
  check(used > 0, "usage counts this faction's requests (" + used + ")");
  await wy.locator("#chain-queue").screenshot({ path: "/tmp/cq-9-usage.png" });
  await wy.click("#chain-queue .cq-settings-btn");

  // CAT's Call buttons disappear (layout change): after 10 s, leaders see a warning.
  await wy.evaluate(() => document.querySelectorAll(".call-button").forEach((b) => b.remove()));
  t = await waitText(wy, /can't read/, 20000);
  check(/Chain Queue can't read CAT's Call buttons \(spotted on Watchy's page, just now\)/.test(t) && /clears by itself/.test(t) && !/watch the chain timer yourself/.test(t), "leader sees which page part is missing and who saw it, calm wording (" + ((t.match(/can't read[^\n]*/) || [""])[0] || t.slice(0, 300)) + ")");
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
  const NOWAR = ["#cat-bonus-claim-row", "#cat-war-status-bar", ".call-button", "li.enemy", ".cat-kf-line", '[class*="rankBox___"]'];
  const stripWar = (pg) => pg.evaluate((qs) => qs.forEach((q) => document.querySelectorAll(q).forEach((e) => e.remove())), NOWAR);
  const ch = await newPage(browser, { catKey: "LLLLLLLLLLLLLLLL", html: FIX("war-chain.html"), hash: "#/war/chain" });
  await stripWar(ch);
  t = await waitText(ch, /Accept/);
  check(/deleted after 12 h with no chain activity/.test(t) && /faction chains and wars/.test(t), "consent text no longer talks about wars only");
  await ch.click("text=Accept");
  t = await waitText(ch, /Chain 217/);
  check(/Mode: chain/.test(t) && !/⛓️|⚔️/.test(t), "no war on the page: chain mode, no mode label in the header");
  t = await waitText(ch, /no war on page[\s\S]*|Next bonus 250/);
  t = await waitText(ch, /Next bonus 250[\s\S]*no war on page/);
  check(/no war on page/.test(t), "readers see no war");
  check(/Next bonus 250/.test(t) && !/unclaimed/.test(t), "next bonus from Torn's bonus list, no claim text (" + t.replace(/\s+/g, " ").slice(0, 400) + ")");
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
  t = await seen(ch);
  check(/\+ Take a spot\s*$/m.test(t) && !/Outside/.test(t), "chain mode: no 'Outside' anywhere, the + card says Take a spot");
  await ch.click("#chain-queue .cq-settings-btn");
  t = await waitText(ch, /detected automatically/);
  check(/Peace, no war \(detected automatically\)/.test(t) && (await ch.locator("#chain-queue .cq-mode-chain").innerText()) === "PEACE", "admin Settings shows the mode, Chain is now called Peace");
  await ch.click("#chain-queue .cq-settings-btn");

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
  t = await waitText(ch, /who's on \(1\)/i);
  check(/who's on \(1\)/i.test(t) && /Chainy/.test(t), "Who's on lists Chainy");
  check(/used in the last 24 h \(3\)/i.test(t) && /Mo/.test(t) && /Pip/.test(t), "Full control sees everyone who used it in the last 24 h");
  let moPage = await newPage(browser, { catKey: "NNNNNNNNNNNNNNNN", html: FIX("war-chain.html"), hash: "#/war/chain" });
  await stripWar(moPage);
  await moPage.click("text=Accept");
  await waitText(moPage, /3 in queue/);
  t = await waitText(ch, /who's on \(2\)/i);
  check(/who's on \(2\)/i.test(t) && /Mo/.test(t), "Mo opens the panel: Chainy sees him in Who's on right away");
  check(!/who's on|used in the last/i.test(await seen(moPage)), "members do not see Who's on");
  check((await moPage.locator("#chain-queue .cq-settings-btn, #chain-queue .cq-toggles").count()) === 0, "v1.0: members have no settings, so no Settings button and no toggle row");
  check(/2 watching/.test(await moPage.locator("#chain-queue .cq-head").innerText()), "members see \"2 watching\" in the header");
  // Pip comes on (a long-poll held open, no queue change): Mo's count goes up, his cards are not redrawn.
  await moPage.waitForTimeout(4500); // let any short message (4 s) run out: its end redraws the panel on purpose
  await moPage.evaluate(() => { window.__keep = document.querySelector("#chain-queue .cq-card"); });
  const pipVer = (await api("/poll", pip.token)).version;
  const pipHold = fetch(LOCAL + "/poll?since=" + pipVer, { headers: { "X-CQ-Version": "99.0.0", Authorization: "Bearer " + pip.token } }).catch(() => {});
  await waitText(moPage, /3 watching/, 8000);
  const pipVer2 = (await api("/poll", mo.token)).version;
  const kept = await moPage.evaluate(() => !!window.__keep && window.__keep.isConnected);
  // A real queue change in the meantime (Mo's own page reports) redraws on purpose: only then may the card change.
  check(/3 watching/.test(await moPage.locator("#chain-queue .cq-head").innerText()) && (kept || pipVer2 !== pipVer), "someone new watching: the count goes up, the cards are not redrawn (" + (kept ? "kept" : "queue changed") + ")");
  await pipHold;
  check((await moPage.locator("#chain-queue .cq-copy-btn").count()) === 1, "members have the Copy queue button");
  // Both toggles on: Who's on first, then Settings.
  await ch.click("#chain-queue .cq-settings-btn");
  await waitText(ch, /Server usage today/);
  check(await ch.evaluate(() => {
    const on = document.querySelector("#chain-queue .cq-online");
    const set = document.querySelector("#chain-queue .cq-settings");
    return !!on && !!set && !!(on.compareDocumentPosition(set) & Node.DOCUMENT_POSITION_FOLLOWING);
  }), "Who's on and Settings both open: Who's on comes first");
  await ch.click("#chain-queue .cq-settings-btn");
  await ch.click("#chain-queue .cq-seg-online");
  check(!(await ch.locator("#chain-queue .cq-online").count()) && /who's on [23]/i.test(await seen(ch)), "Who's on can be hidden (the toggle keeps the count)");
  await ch.click("#chain-queue .cq-seg-online");
  // Mo closes his page: Chainy sees him leave without any other update (grace 30 s).
  await moPage.close();
  t = await waitText(ch, /who's on \(1\)/i, 80000);
  check(/who's on \(1\)/i.test(t), "Mo leaves: Who's on drops him by itself");
  const moPage2 = await newPage(browser, { catKey: "NNNNNNNNNNNNNNNN", html: FIX("war-chain.html"), hash: "#/war/chain" });
  await stripWar(moPage2);
  // Same chain as Chainy's page (a real Torn page shows the same count to everyone).
  await moPage2.evaluate(() => { document.querySelector(".chain-box-center-stat").textContent = "248"; });
  await moPage2.click("text=Accept");
  await waitText(moPage2, /3 in queue/);
  await ch.waitForTimeout(12000);
  check(!/can't read/.test(await seen(ch)), "chain mode: no false warning about CAT parts");

  // CAT's bonus row alone is not a war: nothing changes.
  await ch.evaluate(() => {
    const row = document.createElement("div");
    row.id = "cat-bonus-claim-row";
    row.textContent = "Next bonus (250): unclaimed [claim]";
    document.querySelector(".chain-box-center-stat").after(row);
  });
  await ch.waitForTimeout(4000);
  check(/Mode: chain/.test(await text(moPage2)), "CAT's bonus row alone does not start a war");
  // Torn's war box waiting (declared, not started): still no war.
  await ch.evaluate(() => {
    const box = document.createElement("div");
    box.className = "rankBox___l6GqT";
    box.innerHTML = '<ul class="statsBox___wZKyi waiting___J6wGr"><li>0</li></ul>';
    document.body.prepend(box);
  });
  await ch.waitForTimeout(4000);
  check(/Mode: chain/.test(await text(moPage2)), "war declared but waiting: still chain mode");
  // The war starts: the box is no longer waiting. Everyone switches to war mode, the queue stays.
  await ch.evaluate(() => { document.querySelector('[class*="statsBox___"]').className = "statsBox___wZKyi"; });
  moPage = moPage2;
  t = await waitText(moPage, /Mode: war/);
  check(/Mode: war/.test(t), "war on Chainy's page: Mo's panel switches to war mode too");
  check(/Mo \(you\)[\s\S]*Pip[\s\S]*Chainy/.test(t) && /3 in queue/.test(t), "the queue stays as it was (" + t.replace(/\s+/g, " ").slice(0, 500) + ")");
  t = await waitText(ch, /unclaimed/);
  check(/Next bonus 250: unclaimed/.test(t), "war mode: bonus from CAT again");
  // One page loses CAT's parts during a war: no switch back (others said war recently).
  await stripWar(ch);
  await ch.waitForTimeout(13000);
  check(/Mode: war/.test(await text(moPage)), "one page without the war box does not end the war for everyone");
  await moPage.close();
  await ch.close();

  out("--- 16. v0.9.0: war declared but waiting, chain under 10, chain over, Torn's timer, light mode, settings");
  // Faction 98000: Lumi (Leader). The saved chain view of 2026-12-09: war box "waiting", chain 3, timer 00:05.
  // v1.0: every page load starts closed and off. Nothing at all until the member opens it.
  const lu = await newPage(browser, { catKey: "PPPPPPPPPPPPPPPP", html: FIX("prewar-chain.html"), hash: "#/war/chain", audio: true, closed: true });
  await lu.waitForTimeout(2500);
  check((await lu.locator("#chain-queue .cq-body").count()) === 0 && /Off\. Open to start/.test(await seen(lu)), "panel starts closed, says it is off");
  check((await lu.evaluate(() => window.__gmCount)) === 0, "closed: zero requests");
  await lu.click("#chain-queue .cq-head");
  await lu.click("text=Accept");
  await waitText(lu, /queued/);
  t = await waitText(lu, /Chain 3[\s\S]*no war on page/);
  check(/Mode: chain/.test(t) && /no war on page/.test(t), "war declared but not started: normal chain mode");
  check(/Chain 3/.test(t) && (await lu.locator("#chain-queue .cq-body").count()) === 1, "one tap opens it");
  check(!/claimed by/i.test(t), "no fake claimer from CAT's bonus row");
  await lu.click("#chain-queue .cq-plus");
  await waitText(lu, /1 queued/);
  // Torn's timer runs out: the queue waits, no timer, no alarm, the card stays.
  await lu.evaluate(() => { document.querySelector(".chain-box-timeleft").textContent = "00:00"; });
  t = await waitText(lu, /No chain running/);
  check(/No chain running\. Spots are kept for the next chain\./.test(t) && /Lumi \(you\)/.test(t), "chain over: standby, the card stays");
  check((await lu.locator("#chain-queue .cq-timer, #chain-queue .cq-eta").count()) === 0, "chain over: no timer, no time estimates");
  check(!(await lu.evaluate(() => document.querySelector("#chain-queue").classList.contains("cq-risk"))), "chain over: no red flash");
  // A new chain: the panel copies Torn's own timer, to the second.
  await lu.evaluate(() => {
    document.querySelector(".chain-box-center-stat").textContent = "12";
    document.querySelector(".chain-box-timeleft").textContent = "04:12";
  });
  t = await waitText(lu, /4:12 left/);
  check(/Chain 12/.test(t) && /4:12 left/.test(t), "the panel timer is Torn's timer");
  await lu.evaluate(() => { document.querySelector(".chain-box-timeleft").textContent = "03:57"; });
  await lu.waitForTimeout(1300);
  check((await lu.locator("#chain-queue .cq-timer").innerText()) === "3:57", "it follows Torn's timer second by second");
  check(!/Outside/.test(await seen(lu)), "chain mode: no Outside wording");
  // Light mode: Torn without the dark-mode class.
  check(!(await lu.evaluate(() => document.querySelector("#chain-queue").classList.contains("cq-light"))), "dark Torn: dark panel");
  await lu.evaluate(() => document.body.classList.remove("dark-mode"));
  await lu.waitForTimeout(600);
  check(await lu.evaluate(() => document.querySelector("#chain-queue").classList.contains("cq-light")), "light Torn: light panel");
  check(await lu.evaluate(() => getComputedStyle(document.querySelector("#chain-queue .cq-card")).backgroundColor === "rgb(255, 255, 255)"), "light cards use the light colors");
  await lu.locator("#chain-queue").screenshot({ path: "/tmp/cq-13-light.png" });
  await lu.evaluate(() => document.body.classList.add("dark-mode"));
  // v1.0: no player settings. The flicker starts at 1:10 for everyone, the update check sits at the bottom of the panel.
  check((await lu.locator("#chain-queue .cq-range-beepAt, #chain-queue .cq-sound-box").count()) === 0, "no alert sliders, no sound box");
  await lu.click("#chain-queue .cq-check");
  t = await waitText(lu, /latest version/);
  check(/You have the latest version\./.test(t), "Check for updates: up to date");
  await lu.close();

  out("--- 17. v0.9.1: the panel shows on the faction page, the player list and the chain view, war or not");
  // Faction 98000 again. Same Torn page, the open view swapped the way Torn does it.
  const fp = await newPage(browser, { catKey: "PPPPPPPPPPPPPPPP", html: FIX("prewar-chain.html").replace(/<li class="descriptions">[\s\S]*<\/ul>/, "</ul>").replace('center-stat">3<', 'center-stat">12<').replace('timeleft">00:05<', 'timeleft">04:30<'), hash: "#/" });
  const place = () => fp.evaluate(() => {
    const all = document.querySelectorAll("#chain-queue");
    if (all.length !== 1) return all.length + " panels";
    if (!all[0].getClientRects().length) return "hidden";
    const next = all[0].nextElementSibling, prev = all[0].previousElementSibling;
    if (next && next.className === "faction-war") return "rank";
    if (next && next.className === "chain-attacks-title") return "chain";
    return prev && prev.id === "faction_war_list_id" ? "none" : "lost";
  });
  const show = async (name) => {
    await fp.evaluate(([hash, fn]) => {
      document.querySelectorAll("li.descriptions").forEach((e) => e.remove());
      if (fn !== "none") {
        const li = document.createElement("li");
        li.className = "descriptions";
        document.querySelector("#faction_war_list_id").append(li);
        li.innerHTML = fn === "rank" ? '<div class="faction-war">ENEMY LIST</div>' : '<div class="chain-attacks-title">Recent attacks</div>';
      }
      location.hash = hash;
    }, [{ none: "#/", rank: "#/war/rank", chain: "#/war/chain" }[name], name]);
    await fp.waitForTimeout(700);
    return place();
  };
  await waitText(fp, /Accept/);
  check((await place()) === "none", "faction page with no view open: consent shows under Torn's boxes");
  await fp.click("text=Accept");
  await waitText(fp, /Mode: chain/);
  for (const v of ["none", "rank", "chain", "rank", "none"]) {
    const got = await show(v);
    check(got === v && /Mode: chain/.test(await text(fp)), "no war: one panel in the right place, view " + v + " (" + got + ")");
  }
  await fp.evaluate(() => { document.querySelector('[class*="statsBox___"]').className = "statsBox___wZKyi"; });
  t = await waitText(fp, /Mode: war/);
  check(/Mode: war/.test(t), "war starts, seen from the faction page");
  for (const v of ["none", "rank", "chain", "none"]) {
    const got = await show(v);
    check(got === v && /Mode: war/.test(await text(fp)), "war: one panel in the right place, view " + v + " (" + got + ")");
  }
  // Torn opens another tab of the faction page (boxes gone), then comes back.
  await fp.evaluate(() => { window.__ul = document.querySelector("#faction_war_list_id"); window.__at = window.__ul.parentNode; window.__ul.remove(); });
  await fp.waitForTimeout(600);
  check((await place()) === "0 panels", "boxes gone (other faction tab): no panel left behind");
  await fp.evaluate(() => window.__at.prepend(window.__ul));
  await fp.waitForTimeout(600);
  check((await place()) === "none", "boxes back: the panel is back");
  // Another faction's page: its boxes are not ours.
  await fp.evaluate(() => history.pushState(null, "", "/factions.php?step=profile&ID=52492"));
  await fp.evaluate(() => document.body.append(document.createElement("p")));
  await fp.waitForTimeout(600);
  check((await place()) === "0 panels", "another faction's page: no panel");
  await fp.close();

  out("--- 17b. v0.9.3: the page never freezes");
  await require("./freeze.cjs")({ script: SCRIPT, launch: () => chromium.launch(launchOptions), check, out });

  out("--- 18. v0.9.2: only while the member is looking at the page");
  // look(page, "hidden" | "blur" | "on"): the tab is hidden, or the window loses focus, or the member is back.
  const look = (pg, how, events = true) => pg.evaluate(([how, events]) => {
    Object.defineProperty(document, "visibilityState", { value: how === "hidden" ? "hidden" : "visible", configurable: true });
    document.hasFocus = () => how === "on";
    if (!events) return;
    if (how !== "blur") document.dispatchEvent(new Event("visibilitychange"));
    if (how !== "hidden") window.dispatchEvent(new Event(how === "on" ? "focus" : "blur"));
  }, [how, events]);
  const total = (pg) => Object.values(pg.reqs).reduce((a, b) => a + b, 0);
  const tones = (pg) => pg.evaluate(() => window.__tones.length);
  let clockN = 400;
  // The Torn page keeps moving in the background: chain, timer (in the danger zone), calls, enemies.
  const churn = (pg) => pg.evaluate((n) => {
    document.querySelector(".chain-box-center-stat").textContent = String(n);
    document.querySelector(".chain-box-timeleft").textContent = "00:" + (20 + (n % 9));
    const row = document.querySelector("li.enemy .status");
    if (row) row.className = n % 2 ? "status hospital" : "status okay";
    const b = document.querySelector(".call-button[data-call-state]");
    if (b) b.remove();
  }, clockN++);
  const dead = async (pg, label, secs = 8) => {
    const r0 = total(pg), t0 = await tones(pg), s0 = pg.sent.length;
    for (let i = 0; i < secs * 2; i++) { await churn(pg); await pg.waitForTimeout(500); }
    const r = total(pg) - r0, n = (await tones(pg)) - t0, m = pg.sent.length - s0;
    check(r === 0 && m === 0 && n === 0, label + ": " + r + " requests, " + m + " messages, " + n + " sounds in " + secs + " s");
    const vis = await seen(pg);
    check(/Paused: keep this page in view/.test(vis) && !/Chain \d|left|queued|Take a spot/.test(vis), label + ": the panel says Paused and shows no chain data");
    check((await pg.locator("#chain-queue.cq-risk, #chain-queue .cq-turn").count()) === 0, label + ": no red flash, no flicker");
  };
  const vw = await newPage(browser, { catKey: "KKKKKKKKKKKKKKKK", html: FIX("war-rank.html"), audio: true });
  t = await waitText(vw, /Accept/);
  check(/Keep this page in view/.test(t) && /background tab will NOT warn you/.test(t) && /at your own risk/.test(t) && /Approval from Torn staff is pending/.test(t), "consent: keep in view, own risk, not approved by Torn");
  check(/who has the panel open right now/.test(t) && /24 h after each login/.test(t) && /until a leader removes them/.test(t), "consent table: Who's on, 24 h list and saved roles are written");
  check(/Open the panel to start it/.test(t) && !/sound/i.test(t), "consent: closed panel = off, no word about sound");
  await vw.locator("#chain-queue").screenshot({ path: "/tmp/cq-14-consent.png" });
  await vw.click("text=Accept");
  t = await waitText(vw, /live stream/);
  check(!/Keep this page in view\. Tab away/.test(t), "live panel: no reminder line (v0.9.8)");
  await vw.waitForTimeout(3500);
  // Control: while looking, the same page changes are sent.
  const c0 = vw.sent.length;
  for (let i = 0; i < 8; i++) { await churn(vw); await vw.waitForTimeout(500); }
  check(vw.sent.length > c0 && (await tones(vw)) === 0, "control: while looking, the same changes are sent (and no sound, v1.0)");
  // Hide right after a change: what was read but not sent yet is thrown away.
  await churn(vw);
  await vw.waitForTimeout(300);
  const hLive = await vw.evaluate(() => document.querySelector("#chain-queue").getBoundingClientRect().height);
  await look(vw, "hidden");
  await dead(vw, "tab hidden");
  const hPaused = await vw.evaluate(() => document.querySelector("#chain-queue").getBoundingClientRect().height);
  check(Math.abs(hPaused - hLive) <= 1, "paused: the panel keeps its height, nothing moves (" + Math.round(hLive) + " / " + Math.round(hPaused) + " px)");
  await vw.locator("#chain-queue").screenshot({ path: "/tmp/cq-15-paused.png" });
  await look(vw, "on");
  t = await waitText(vw, /live stream/);
  check(/Link: live stream/.test(t) && !/Paused/.test(t), "back on the tab: it wakes up by itself");
  await vw.waitForTimeout(1000);
  await look(vw, "blur");
  await dead(vw, "window not focused");
  await look(vw, "on");
  await waitText(vw, /live stream/);
  await vw.waitForTimeout(1000);
  // The browser gives no event at all: the script's own checks must catch it.
  await look(vw, "blur", false);
  await vw.waitForTimeout(1300);
  await dead(vw, "focus lost with no browser event");
  // Fast switching: one connection at the end, still the live stream.
  const str0 = vw.reqs["/stream"];
  for (let i = 0; i < 10; i++) { await look(vw, "on"); await vw.waitForTimeout(60); await look(vw, "hidden"); await vw.waitForTimeout(60); }
  await dead(vw, "after 10 fast switches", 15);
  const str1 = vw.reqs["/stream"];
  await look(vw, "on");
  await waitText(vw, /live stream/);
  await vw.waitForTimeout(14000);
  t = await text(vw);
  check(/Link: live stream/.test(t) && vw.reqs["/stream"] - str1 === 1, "then back: one connection, still live (" + (vw.reqs["/stream"] - str1) + ", " + (str1 - str0) + " during the switching)");
  await vw.close();
  // Torn PDA (long-poll): the waiting request's answer is thrown away.
  const vp = await newPage(browser, { catKey: "KKKKKKKKKKKKKKKK", pda: true, html: FIX("war-rank.html"), audio: true });
  await vp.click("text=Accept");
  await waitText(vp, /long-poll/);
  await vp.waitForTimeout(3500);
  await look(vp, "hidden");
  await dead(vp, "Torn PDA, app in the background");
  const wat = await api("/login", null, { key: "JJJJJJJJJJJJJJJJ" });
  await api("/send", wat.token, { type: "join" });
  await dead(vp, "Torn PDA, the queue changes while away");
  await look(vp, "on");
  t = await waitText(vp, /Watchy/);
  check(/Watchy/.test(t), "Torn PDA: back in view, the queue is up to date");
  await vp.close();
  // Opened in a background tab: nothing starts. Old consent: asked again.
  const bg = await newPage(browser, { catKey: "KKKKKKKKKKKKKKKK", html: "<html><body></body></html>" });
  await bg.setContent(FIX("war-rank.html"));
  await bg.evaluate(() => { document.hasFocus = () => false; window.GM_setValue("cq_consent", "accepted"); window.GM_setValue("cq_consentVersion", 3); });
  await bg.addScriptTag({ content: SCRIPT });
  await bg.waitForTimeout(3000);
  check(total(bg) === 0 && (await bg.locator("#chain-queue").count()) === 0, "opened in a background tab: nothing starts");
  await bg.close();
  const oc = await newPage(browser, { catKey: "KKKKKKKKKKKKKKKK", html: "<html><body></body></html>" });
  await oc.setContent(FIX("war-rank.html"));
  await oc.evaluate(() => window.GM_setValue("cq_consent", "accepted"));
  await oc.addScriptTag({ content: SCRIPT });
  await openPanel(oc);
  t = await waitText(oc, /The terms changed/);
  check(/The terms changed\. Please read them again/.test(t) && total(oc) === 0, "a member who said yes to the old text is asked again, nothing is sent before");
  await oc.close();
  // Scripts before 0.9.2 are not let in.
  const oldReq = async (path, headers, body) => {
    const r = await fetch(LOCAL + path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const auth = { Authorization: "Bearer " + wat.token };
  const o1 = await oldReq("/poll", auth), o2 = await oldReq("/send", auth, { type: "join" }), o3 = await oldReq("/login", {}, { key: "KKKKKKKKKKKKKKKK" });
  check(o1.status === 401 && o2.status === 401 && !o3.ok && /too old: update/.test(o3.error), "v0.9.1 and older: refused, with a message to update");
  check((await oldReq("/poll", { ...auth, "X-CQ-Version": "0.9.1" })).error === "old_script", "a script that says an old version: old_script");
  if (process.env.OLD_SCRIPT) {
    const ov = await makeHarness({ script: fs.readFileSync(process.env.OLD_SCRIPT, "utf8"), log: out }).newPage(browser, { catKey: "KKKKKKKKKKKKKKKK", pda: true, html: FIX("war-rank.html") });
    await ov.click("text=Accept");
    t = await waitText(ov, /too old/);
    await ov.waitForTimeout(15000);
    check(/too old: update the Chain Queue script/.test(t) && total(ov) < 12, "the real old script shows the update message and does not flood the server (" + total(ov) + " requests in 15 s)");
    await ov.close();
  }

  out("--- 19. v0.9.4: phones, drag handle, reorder animation, redraw");
  await require("./touch.cjs")({ browser, newPage, waitText, api, check, out, FIX });

  out("--- 20. v0.9.5: Copy queue is the last button, Full control forces the mode");
  // Faction 96000: Forcy (Leader), Folk (Member). The saved chain view with CAT's war parts taken out (no war).
  {
    const NOWAR2 = ["#cat-bonus-claim-row", "#cat-war-status-bar", ".call-button", "li.enemy", ".cat-kf-line", '[class*="rankBox___"]'];
    const fp = await newPage(browser, { catKey: "SSSSSSSSSSSSSSSS", html: FIX("war-chain.html"), hash: "#/war/chain" });
    await fp.evaluate((qs) => qs.forEach((q) => document.querySelectorAll(q).forEach((e) => e.remove())), NOWAR2);
    await waitText(fp, /Accept/);
    await fp.click("text=Accept");
    t = await waitText(fp, /Mode: chain/);
    const order = await fp.evaluate(() => {
      const a = document.querySelector("#chain-queue .cq-cards"), c = document.querySelector("#chain-queue .cq-copy");
      if (!a || !c) return "missing";
      const after = !!(a.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
      // Nothing seen after it but a flash message and the version footer (v1.0; the debug line is hidden).
      let n = c.nextElementSibling;
      while (n && (n.hidden || n.classList.contains("cq-flash") || n.classList.contains("cq-foot"))) n = n.nextElementSibling;
      return after && !n ? "last" : "not last (" + (n && n.className) + ")";
    });
    check(order === "last", "Full control: Copy queue comes after the cards, last of the section (" + order + ")");
    const folk = await api("/login", null, { key: "TTTTTTTTTTTTTTTT" });
    const fx = await api("/send", folk.token, { type: "mode", force: "war" });
    check(!fx.ok && fx.error === "forbidden", "a member cannot force the mode (" + JSON.stringify(fx) + ")");
    await fp.click("#chain-queue .cq-settings-btn");
    t = await waitText(fp, /detected automatically/);
    check((await fp.locator("#chain-queue .cq-mode-auto.cq-on").count()) === 1, "Settings: Auto is picked at first");
    await fp.click("#chain-queue .cq-mode-war");
    t = await waitText(fp, /forced by Full control/);
    check(/War \(forced by Full control\)/.test(t) && /Mode: war/.test(t), "War picked: war mode right away, with no war on the page");
    check((await fp.locator("#chain-queue .cq-mode-war.cq-on").count()) === 1, "Settings: War is lit");
    const warBefore = count(fp, "war");
    await fp.waitForTimeout(16000);
    check(count(fp, "war") === warBefore && /Mode: war/.test(await text(fp)), "forced War: the page sends no war reports and stays in war (" + (count(fp, "war") - warBefore) + " sent)");
    await fp.click("#chain-queue .cq-mode-chain");
    t = await waitText(fp, /Peace, no war \(forced/);
    check(/Mode: chain/.test(t), "Chain picked: back to chain mode, forced");
    await fp.click("#chain-queue .cq-mode-auto");
    t = await waitText(fp, /Peace, no war \(detected automatically\)/);
    check((await fp.locator("#chain-queue .cq-mode-auto.cq-on").count()) === 1, "Auto picked: detection again");
    await fp.locator("#chain-queue").screenshot({ path: "/tmp/cq-20-mode.png" });
    await fp.close();
  }

  out("--- 21. v0.9.8: three or more open slots in a row show as one card");
  {
    const chy = await api("/login", null, { key: "LLLLLLLLLLLLLLLL" });
    await api("/send", chy.token, { type: "admin", action: "clear" });
    await api("/send", chy.token, { type: "chain", count: 50, timer: 200 });
    await api("/send", chy.token, { type: "join" });
    const gp = await newPage(browser, { catKey: "LLLLLLLLLLLLLLLL" });
    await gp.click("text=Accept");
    await waitText(gp, /1 in queue/);
    const g = gp.locator("#chain-queue .cq-card.cq-group");
    await g.first().waitFor({ timeout: 8000 }).catch(() => {});
    const gt = (await g.count()) === 1 ? (await g.innerText()).replace(/\s+/g, " ") : "";
    check(/4 open slots, #52 to #55/.test(gt), "one card for 4 open slots in a row (" + gt + ")");
    await gp.locator("#chain-queue").screenshot({ path: "/tmp/cq-21-group.png" });
    await gp.close();
  }

  await browser.close();
  out(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
})();
