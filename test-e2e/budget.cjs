// Budget test: how many requests does a full war cost on the Cloudflare free plan?
//
// Opens 20 members (10 desktop, 10 Torn PDA) on a fake war page, plays a busy war hour
// squeezed into a few minutes, and counts every request the scripts make.
// Usage: node test-e2e/budget.cjs userscript/chain-queue.user.js
// Env: SIM_DESKTOP, SIM_PDA (members of each kind), SIM_MINUTES (busy phase length, real minutes),
//      SIM_MODE=chain (no war: chain view with no CAT parts, hits only, as in a long chain outside wars).
// Needs the fake Torn API and the local worker, like run.cjs (see README).
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const fs = require("fs");
const { makeHarness } = require("./harness.cjs");

const SCRIPT = fs.readFileSync(process.argv[2], "utf8");
const DESKTOP = Number(process.env.SIM_DESKTOP || 10);
const PDA = Number(process.env.SIM_PDA || 10);
const BUSY_MIN = Number(process.env.SIM_MINUTES || 6);
const out = (...a) => console.log(...a);
const { newPage, api } = makeHarness({ script: SCRIPT, log: () => {} });

const CHAIN = process.env.SIM_MODE === "chain";
// One busy war hour, played in BUSY_MIN real minutes. Chain mode: one hour of holding the chain (a hit every 4 min).
const HOUR = CHAIN ? { hits: 15, enemyChanges: 0, callChanges: 0 } : { hits: 15, enemyChanges: 60, callChanges: 30 };

const { PAGE_HTML, CHAIN_PAGE_HTML, APPLY, world, tickWorld, hit, enemyChange, callChange } = require("./sim.cjs");

// ---------- run ----------
(async () => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const pages = [];
  out(`Opening ${DESKTOP} desktop + ${PDA} Torn PDA members...`);
  for (let i = 0; i < DESKTOP + PDA; i++) {
    const key = "M" + String(i + 1).padStart(15, "0");
    const p = await newPage(browser, { catKey: key, pda: i >= DESKTOP, html: CHAIN ? CHAIN_PAGE_HTML : PAGE_HTML, hash: CHAIN ? "#/war/chain" : "#/war/rank" });
    p.kind = i >= DESKTOP ? "pda" : "desktop";
    await p.addScriptTag({ content: APPLY });
    await p.evaluate((w) => window.__apply(w), world);
    await p.click("text=Accept");
    pages.push(p);
  }
  // Wait until every member is live.
  for (const p of pages) await p.waitForFunction(() => /Connected as/.test((document.querySelector("#cq-debug") || {}).textContent || ""), null, { timeout: 60000 });
  out("All live.");

  const applyAll = () => Promise.all(pages.map((p) => p.evaluate((w) => window.__apply(w), world).catch(() => {})));
  const snapshot = () => pages.map((p) => ({ ...p.reqs }));
  const diff = (a, b) => {
    const tot = {};
    b.forEach((r, i) => {
      for (const k of Object.keys(r)) {
        const key = pages[i].kind + " " + k;
        tot[key] = (tot[key] || 0) + r[k] - ((a[i] || {})[k] || 0);
      }
    });
    return tot;
  };

  // Settle: first full picture from everyone.
  for (let s = 0; s < 15; s++) {
    tickWorld();
    await applyAll();
    await new Promise((r) => setTimeout(r, 1000));
  }

  // Quiet phase: only the timers tick.
  const QUIET_MIN = 2;
  out(`Quiet phase (${QUIET_MIN} min)...`);
  const q0 = snapshot();
  for (let s = 0; s < QUIET_MIN * 60; s++) {
    tickWorld();
    await applyAll();
    await new Promise((r) => setTimeout(r, 1000));
  }
  const quiet = diff(q0, snapshot());

  // Busy phase: one war hour of events in BUSY_MIN minutes.
  out(`Busy phase (${BUSY_MIN} min = 1 war hour: ${HOUR.hits} hits, ${HOUR.enemyChanges} enemy status changes, ${HOUR.callChanges} call changes)...`);
  const secs = BUSY_MIN * 60;
  const plan = [];
  for (const [kind, n] of Object.entries(HOUR)) for (let i = 0; i < n; i++) plan.push({ at: Math.floor(((i + 0.5) * secs) / n), kind });
  const b0 = snapshot();
  for (let s = 0; s < secs; s++) {
    tickWorld();
    for (const ev of plan.filter((x) => x.at === s)) {
      if (ev.kind === "hits") hit();
      if (ev.kind === "enemyChanges") enemyChange();
      if (ev.kind === "callChanges") callChange();
    }
    await applyAll();
    await new Promise((r) => setTimeout(r, 1000));
  }
  const busy = diff(b0, snapshot());

  // Usage as counted by the worker (if this version has it).
  const lead = await api("/login", null, { key: "M000000000000001" });
  const st = await api("/poll", lead.token).catch(() => null);
  const usage = st && st.usage ? { worker: st.usage.worker, durable: st.usage.durable, writes: st.usage.writes } : null;

  // ---------- report ----------
  const per = (o, kind, path) => o[kind + " " + path] || 0;
  const n = { desktop: DESKTOP, pda: PDA };
  out("\nMeasured (all members together):");
  out("  path               quiet/min   busy war hour");
  for (const kind of ["desktop", "pda"]) {
    for (const path of ["/send", "/stream", "/poll", "/config", "/login"]) {
      const qv = per(quiet, kind, path) / QUIET_MIN;
      const bv = per(busy, kind, path);
      if (qv || bv) out(`  ${(kind + " " + path).padEnd(18)} ${qv.toFixed(1).padStart(9)}   ${String(bv).padStart(13)}`);
    }
  }

  // Per hour for a 20-member war: idle cost (a full hour of quiet, plus fixed reconnects) + event cost.
  // Fixed per member per hour: desktop stream reconnects 6, PDA long-polls at least 72 (one per 50 s).
  const quietHour = (kind, path) => (per(quiet, kind, path) / QUIET_MIN) * 60;
  const eventsOnly = (kind, path) => Math.max(0, per(busy, kind, path) - (per(quiet, kind, path) / QUIET_MIN) * BUSY_MIN);
  const sends = quietHour("desktop", "/send") + quietHour("pda", "/send") + eventsOnly("desktop", "/send") + eventsOnly("pda", "/send");
  const streams = n.desktop * 6;
  const polls = Math.max(n.pda * 72, quietHour("pda", "/poll")) + eventsOnly("pda", "/poll");
  // The worker's own alarms (1:10, 0:30, hit wait) and the polls they end: about 3 state changes per hit.
  const alarms = HOUR.hits * 4;
  const alertPolls = HOUR.hits * 3 * n.pda;
  const workerReq = sends + streams + polls + alertPolls;
  const doReq = workerReq + alarms;
  out(`\nEstimated per busy ${CHAIN ? "chain" : "war"} hour (${n.desktop} desktop + ${n.pda} PDA):`);
  if (usage && st) out("Mode at the end: " + st.mode);
  out(`  sends ${Math.round(sends)}, streams ${streams}, long-polls ${Math.round(polls + alertPolls)}, alarms ${alarms}`);
  out(`  Worker requests:         ${Math.round(workerReq)} per hour -> ${Math.round(workerReq * 24)} per day (free plan 100,000)`);
  out(`  Durable Object requests: ${Math.round(doReq)} per hour -> ${Math.round(doReq * 24)} per day (free plan 100,000)`);
  out(`  Hours of busy ${CHAIN ? "chain" : "war"} per day before the cap: ${(100000 / doReq).toFixed(1)}`);
  if (usage) out("\nWorker's own count today:", JSON.stringify(usage));
  fs.writeFileSync("/tmp/cq-budget.json", JSON.stringify({ quiet, busy, perHour: { workerReq, doReq, sends, polls, streams } }, null, 2));
  await browser.close();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
