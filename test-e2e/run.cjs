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

// Fake Tampermonkey: GM_* functions. Requests go out from Node (like a real extension), so page CORS does not apply.
// Fake sound device: counts every tone the script plays (frequency of each tone in window.__tones).
const FAKE_AUDIO = `
  window.__tones = [];
  window.AudioContext = class {
    constructor() { this.state = "suspended"; this.currentTime = 0; this.destination = {}; }
    resume() { this.state = "running"; return Promise.resolve(); }
    createOscillator() {
      const o = { type: "", f: 0, connect() {}, stop() {} };
      o.frequency = { setValueAtTime: (f) => { o.f = f; } };
      o.start = () => window.__tones.push(o.f);
      return o;
    }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
  };
`;

const SHIM = (catKey, pda) => `
  ${catKey ? `localStorage.setItem("cat_api_key_script", ${JSON.stringify(JSON.stringify(catKey))});` : ""}
  ${pda ? "window.PDA_httpGet = function(){};" : ""}
  const __gm = {}; window.__gmCount = 0; window.__gmStreams = {};
  window.GM_getValue = (k, d) => (k in __gm ? __gm[k] : d);
  window.GM_setValue = (k, v) => { __gm[k] = v; };
  window.GM_deleteValue = (k) => { delete __gm[k]; };
  window.GM_registerMenuCommand = () => {};
  window.GM_xmlhttpRequest = (d) => {
    window.__gmCount++;
    const id = Math.random().toString(36).slice(2);
    if (d.responseType === "stream") {
      let ctl; const rs = new ReadableStream({ start(c) { ctl = c; } });
      window.__gmStreams[id] = { ctl, enc: new TextEncoder() };
      window.gmStream(id, { method: d.method, url: d.url, headers: d.headers });
      setTimeout(() => d.onloadstart && d.onloadstart({ response: rs }), 0);
      return { abort() { window.gmAbort(id); try { ctl.close(); } catch (e) {} } };
    }
    window.gmFetch({ method: d.method, url: d.url, headers: d.headers, data: d.data }).then(
      (r) => r.error ? d.onerror && d.onerror() : d.onload && d.onload(r));
    return { abort() {} };
  };
`;

async function newPage(browser, { catKey, pda, html, hash, audio } = {}) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const aborts = {};
  // Every message the script sends to /send, for the reader checks.
  page.sent = [];
  page.on("console", (m) => { if (/ChainQueue/.test(m.text())) out("   console:", m.text()); });
  await page.exposeFunction("gmFetch", async (d) => {
    if (/\/send$/.test(d.url)) { try { page.sent.push(JSON.parse(d.data)); } catch (e) {} }
    try {
      const r = await fetch(d.url.replace(WORKER, LOCAL), { method: d.method, headers: d.headers, body: d.data });
      return { status: r.status, responseText: await r.text() };
    } catch (e) { return { error: String(e) }; }
  });
  await page.exposeFunction("gmAbort", (id) => { aborts[id] && aborts[id].abort(); });
  await page.exposeFunction("gmStream", async (id, d) => {
    const ac = new AbortController(); aborts[id] = ac;
    try {
      const r = await fetch(d.url.replace(WORKER, LOCAL), { method: d.method, headers: d.headers, signal: ac.signal });
      const dec = new TextDecoder();
      for await (const chunk of r.body) {
        const text = dec.decode(chunk, { stream: true });
        await page.evaluate(([id, t]) => { const s = window.__gmStreams[id]; s && s.ctl.enqueue(s.enc.encode(t)); }, [id, text]).catch(() => {});
      }
      await page.evaluate((id) => { try { window.__gmStreams[id].ctl.close(); } catch (e) {} }, id).catch(() => {});
    } catch (e) {}
  });
  await page.route("https://www.torn.com/**", (route) => route.fulfill({ contentType: "text/html", body: html || PAGE }));
  await page.addInitScript(SHIM(catKey, pda) + (audio ? FAKE_AUDIO : ""));
  await page.goto("https://www.torn.com/factions.php?step=your&type=1" + (hash || "#/war/rank"));
  await page.addScriptTag({ content: SCRIPT });
  return page;
}

// What players see, plus the hidden details block (connection, role, readers) used by these checks.
const text = (page) => page.evaluate(() => {
  const r = document.querySelector("#chain-queue");
  if (!r) return "";
  const d = r.querySelector("#cq-debug");
  return r.innerText + "\n" + (d ? d.textContent : "");
});
const seen = (page) => page.locator("#chain-queue").innerText();
async function waitText(page, re, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const t = await text(page).catch(() => ""); if (re.test(t)) return t; await page.waitForTimeout(250); }
  return await text(page).catch(() => "");
}
async function api(path, token, body) {
  const r = await fetch(LOCAL + path, { method: body ? "POST" : "GET", headers: token ? { Authorization: "Bearer " + token } : {}, body: body && JSON.stringify(body) });
  return r.json();
}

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
  check(/Chain Queue Script v0\.6\.0 built by Hashul \[4514625\] @ The Great Stag/.test(vis), "footer shows the script version");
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
  check(/Reading: chain 398, 5 calls, 20 enemies, 1 kill feed lines, termed war\./.test(t), "status line shows what the readers see");
  check(/Chain Queue Script v0\.6\.0 built by Hashul \[4514625\] @ The Great Stag/.test(t), "tagline shown");
  check(await rank.evaluate(() => {
    const a = [...document.querySelectorAll("#chain-queue .cq-foot a")].map((x) => x.href);
    return a[0] === "https://www.torn.com/profiles.php?XID=4514625" && a[1] === "https://www.thegreatstag.com/";
  }), "tagline links to the profile and to The Great Stag");
  await rank.waitForTimeout(1500);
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
  await rank.waitForTimeout(800);
  check(count(rank, "chain") === 1, "timer jump of 3 s or more sends the chain once");

  rank.sent.length = 0;
  await rank.evaluate(() => {
    const b = document.querySelector('.call-button[data-cached-member-name="LockeCole"]');
    b.setAttribute("data-call-state", "other:Grimmire:aaaaaaaa-1111-2222-3333-444444444444:online");
  });
  await rank.waitForTimeout(800);
  const callsMsg = rank.sent.find((m) => m.type === "calls");
  check(callsMsg && callsMsg.calls.length === 6 && callsMsg.calls.some((c) => c.caller === "Grimmire" && c.targetId === 3678388), "a new call sends the full call list");
  st = await api("/poll", hashul.token);
  check(st.queued === 6, "worker: Grimmire's call joined the queue");

  rank.sent.length = 0;
  await rank.evaluate(() => {
    const s = document.querySelector('li.enemy[data-cat-uid="3678388"] .status');
    s.classList.remove("okay", "ok"); s.classList.add("hospital", "not-ok"); s.textContent = "00:30:00";
  });
  await rank.waitForTimeout(800);
  const tMsg = rank.sent.find((m) => m.type === "targets");
  check(tMsg && tMsg.targets.length === 1 && tMsg.targets[0].id === 3678388 && tMsg.targets[0].status === "Hospital", "only the enemy that changed is sent");

  rank.sent.length = 0;
  await rank.evaluate(() => {
    const box = document.querySelector(".cat-kf-list");
    const line = (thief, target) => `<div class="cat-kf-line"><span class="cat-kf-tag">HIT</span><b class="cat-kf-thief">${thief}</b> hit <b class="cat-kf-target">${target}</b><span class="cat-kf-meta"> · <span class="cat-kf-ago" data-ts="${Date.now()}">now</span></span></div>`;
    box.insertAdjacentHTML("afterbegin", line("Sk8trix", "OynxVale") + line("SomeEnemy", "Hashul"));
    const c = document.querySelector(".chain-box-center-stat"); c.textContent = "399";
  });
  await rank.waitForTimeout(800);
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
  await cv.waitForTimeout(1000);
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
  t = await waitText(cards, /5 in queue/);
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

  await browser.close();
  out(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
})();
