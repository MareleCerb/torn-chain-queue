// Stress test: the queue survives a worker restart, a member's network dropping, and a long fast war.
// Starts and restarts its own local worker (so do not start one yourself), next to the fake Torn API.
// Usage: node test-e2e/fake-torn.mjs &  then  node test-e2e/stress.cjs userscript/chain-queue.user.js
// Env: PLAYWRIGHT_PATH, CHROME_PATH as for run.cjs. STRESS_HITS (default 40).
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const { spawn, execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { makeHarness } = require("./harness.cjs");
const { PAGE_HTML, APPLY, world, tickWorld, hit, enemyChange, pick } = require("./sim.cjs");

const SCRIPT = fs.readFileSync(process.argv[2], "utf8");
const HITS = Number(process.env.STRESS_HITS || 40);
const ROOT = path.join(__dirname, "..");
const STATE = "/tmp/cq-stress-state";
const out = (...a) => console.log(...a);
let failures = 0;
const check = (ok, label) => { out((ok ? "PASS " : "FAIL ") + label); if (!ok) failures++; };
const { newPage, api } = makeHarness({ script: SCRIPT, log: () => {} });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- local worker, started and stopped by this test ----------
let worker = null;
async function startWorker() {
  fs.writeFileSync(path.join(ROOT, ".dev.vars"), "TORN_API_BASE=http://127.0.0.1:8799\n");
  worker = spawn("npx", ["wrangler", "dev", "--port", "8787", "--ip", "127.0.0.1", "--persist-to", STATE], {
    cwd: ROOT,
    stdio: "ignore",
    detached: true,
  });
  for (let i = 0; i < 90; i++) {
    try {
      const r = await fetch("http://127.0.0.1:8787/ping");
      if (r.ok) return;
    } catch (e) {}
    await sleep(1000);
  }
  throw new Error("worker did not start");
}
function stopWorker() {
  if (!worker) return;
  try { process.kill(-worker.pid, "SIGKILL"); } catch (e) {}
  try { execSync("pkill -f 'wrangler dev' || true"); } catch (e) {}
  worker = null;
}

// ---------- helpers ----------
// The chain count as the worker sees it: the first card is the next hit (#count + 1).
// (The "Chain N" line copies Torn's page, so it would not show whether the worker caught up.)
const panelCount = (p) => p.evaluate(() => {
  const n = document.querySelector('#chain-queue .cq-card[data-i="0"] .cq-num');
  return n ? Number(n.textContent.replace("#", "")) - 1 : null;
});
const queued = (p) => p.evaluate(() => {
  const m = ((document.querySelector("#cq-debug") || {}).textContent || "").match(/(\d+) in queue/);
  return m ? Number(m[1]) : null;
});
const phase = (p) => p.evaluate(() => (document.querySelector("#chain-queue .cq-err") || {}).textContent || "ok");

(async () => {
  fs.rmSync(STATE, { recursive: true, force: true });
  await startWorker();
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

  // Sim1 (Leader, desktop), Sim2 (desktop), Sim3 (Torn PDA).
  const pages = [];
  for (const [i, pda] of [[1, false], [2, false], [3, true]]) {
    const p = await newPage(browser, { catKey: "M" + String(i).padStart(15, "0"), pda, html: PAGE_HTML });
    await p.addScriptTag({ content: APPLY });
    await p.evaluate((w) => window.__apply(w), world);
    await p.click("text=Accept");
    pages.push(p);
  }
  for (const p of pages) await p.waitForFunction(() => /Connected as/.test((document.querySelector("#cq-debug") || {}).textContent || ""), null, { timeout: 60000 });
  const applyAll = () => Promise.all(pages.map((p) => p.evaluate((w) => window.__apply(w), world).catch(() => {})));
  const tick = async (secs) => {
    for (let s = 0; s < secs; s++) {
      tickWorld();
      await applyAll();
      await sleep(1000);
    }
  };
  // Waits until every panel shows what the test expects.
  const agree = async (count, q, ms = 45000) => {
    const end = Date.now() + ms;
    let last = [];
    while (Date.now() < end) {
      last = await Promise.all(pages.map(async (p) => [await panelCount(p), await queued(p)]));
      if (last.every(([c, n]) => c === count && (q == null || n === q))) return { ok: true, last };
      tickWorld();
      await applyAll();
      await sleep(1000);
    }
    return { ok: false, last };
  };
  const setCalls = (list) => {
    world.calls = list.map((caller, k) => ({ caller, callId: "st-" + caller + "-" + world.count + "-" + k, targetId: world.enemies[k].id }));
  };

  out("--- 1. three members, three calls");
  setCalls(["Sim1", "Sim2", "Sim3"]);
  let r = await agree(100, 3);
  check(r.ok, "every panel shows chain 100 and 3 in queue (" + JSON.stringify(r.last) + ")");

  out("--- 2. worker restart in the middle of the war");
  stopWorker();
  await tick(3);
  // While the worker is down: a fourth call and a hit happen on the page.
  world.calls.push({ caller: "Sim4", callId: "st-Sim4-down", targetId: world.enemies[5].id });
  hit();
  await tick(4);
  await startWorker();
  r = await agree(101, 3, 90000);
  check(r.ok, "after the restart every panel catches up: chain 101, the hit took Sim1's slot, Sim4's call joined (" + JSON.stringify(r.last) + ")");
  const lead = await api("/login", null, { key: "M000000000000001" });
  let st = await api("/poll", lead.token);
  check(st.slots.filter((c) => c.id).map((c) => c.owner).join(",") === "Sim2,Sim3,Sim4", "queue order kept across the restart (" + st.slots.filter((c) => c.id).map((c) => c.owner) + ")");
  check((await Promise.all(pages.map(phase))).every((x) => x === "ok"), "no error left on any panel");

  out("--- 3. one member's network drops, the war goes on");
  await pages[1].goOffline();
  hit();
  await tick(6);
  world.calls.push({ caller: "Sim5", callId: "st-Sim5-off", targetId: world.enemies[6].id });
  await tick(4);
  pages[1].goOnline();
  r = await agree(102, 3, 90000);
  check(r.ok, "the member who dropped catches up when back online (" + JSON.stringify(r.last) + ")");

  out(`--- 4. long fast war: ${HITS} hits, calls and enemy changes`);
  const members = ["Sim1", "Sim2", "Sim3", "Sim4", "Sim5", "Sim6"];
  for (let i = 0; i < HITS; i++) {
    // Next caller calls before the hit, like players do.
    const free = members.filter((m) => !world.calls.some((c) => c.caller === m));
    const okay = world.enemies.filter((e) => e.status === "Okay" && !world.calls.some((c) => c.targetId === e.id));
    if (free.length && okay.length) world.calls.push({ caller: pick(free), callId: "lw-" + i, targetId: pick(okay).id });
    await tick(1);
    if (i % 2 === 0) enemyChange();
    hit();
    await tick(2);
  }
  const want = world.count;
  r = await agree(want, null, 60000);
  check(r.ok, `every panel shows chain ${want} after the long war (${JSON.stringify(r.last)})`);
  st = await api("/poll", lead.token);
  check(st.chain.count === want, "worker chain count matches the page (" + st.chain.count + ")");
  const wantQueue = world.calls.length;
  r = await agree(want, wantQueue, 30000);
  check(r.ok, "queue length matches the open calls (" + wantQueue + ", panels " + JSON.stringify(r.last) + ")");
  check((await Promise.all(pages.map(phase))).every((x) => x === "ok"), "no error on any panel after the long war");
  const sends = pages.map((p) => p.reqs["/send"] || 0);
  out("   sends per member:", sends.join(", "), " polls (PDA):", pages[2].reqs["/poll"] || 0);

  await browser.close();
  stopWorker();
  out(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  stopWorker();
  process.exit(1);
});
