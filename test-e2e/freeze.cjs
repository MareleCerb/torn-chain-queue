// Section 17b of run.cjs: pages that froze with 0.9.1 and 0.9.2 (two copies of the script, or another
// script that wants the panel's spot). Each case gets its own browser: a frozen page can block the others.
// Like the real page: tabs and an empty #react-root first, the boxes come 800 ms after the scripts.
const { execFileSync } = require("child_process");
const path = require("path");
const { makeHarness } = require("./harness.cjs");

const BASE = `<html class="x"><head></head><body class="dark-mode"><div id="tabs">Tabs</div><div id="react-root"></div></body></html>`;
const BOXES = `<ul class="f-war-list war-new" id="faction_war_list_id"><li class="act"><div class="chain-box"><span class="chain-box-center-stat">12</span><span class="chain-box-timeleft">04:30</span></div></li>`;
const VIEWS = {
  faction: { hash: "#/", html: BOXES + "</ul>" },
  rank: { hash: "#/war/rank", html: BOXES + '<li class="descriptions"><div class="faction-war">ENEMY LIST</div></li></ul>' },
  chain: { hash: "#/war/chain", html: BOXES + '<li class="descriptions"><div class="chain-attacks-title">Recent attacks</div></li></ul>' },
};

// A fake script that puts its own box in the panel's spot, every time the page changes.
const RIVAL = `(() => {
  const x = document.createElement("div"); x.id = "rival"; x.textContent = "RIVAL";
  new MutationObserver(() => {
    const list = document.querySelector(".faction-war"), ul = document.querySelector("#faction_war_list_id");
    if (list) { if (list.previousElementSibling !== x) list.before(x); }
    else if (ul && ul.nextElementSibling !== x) ul.after(x);
  }).observe(document.body, { childList: true, subtree: true });
})();`;
// The boxes hide whenever the panel is on the page.
const HIDER = `(() => {
  const st = document.createElement("style"); st.textContent = ".gone{display:none}"; document.head.append(st);
  new MutationObserver(() => {
    const ul = document.querySelector("#faction_war_list_id"), on = !!document.querySelector("#chain-queue");
    if (ul && ul.classList.contains("gone") !== on) ul.classList.toggle("gone", on);
  }).observe(document.body, { childList: true, subtree: true });
})();`;

// Runs the scripts in order on one page. Answers "FROZEN" or what is on the page.
async function play(launch, scripts, view, wait = 2500) {
  const v = VIEWS[view];
  const browser = await launch();
  const limit = (p, ms) => Promise.race([p.catch((e) => ({ error: String(e) })), new Promise((r) => setTimeout(() => r("FROZEN"), ms))]);
  try {
    const page = await makeHarness({ script: scripts[0], log: () => {} }).newPage(browser, { html: BASE, hash: v.hash });
    for (const s of scripts.slice(1)) await page.addScriptTag({ content: s });
    await page.evaluate((html) => { setTimeout(() => { document.querySelector("#react-root").innerHTML = html; }, 800); }, v.html);
    await page.waitForTimeout(800 + wait);
    return await limit(page.evaluate(() => {
      const all = [...document.querySelectorAll("#chain-queue")];
      const ul = document.querySelector("#faction_war_list_id");
      const p = all[0];
      const next = p && p.nextElementSibling, prev = p && p.previousElementSibling;
      const spot = !p ? "none" : !p.getClientRects().length ? "hidden"
        : next && next.className === "faction-war" ? "rank"
        : next && next.className === "chain-attacks-title" ? "chain"
        : prev && prev.id === "faction_war_list_id" ? "faction" : "lost";
      return { boxes: !!ul, panels: all.length, spot };
    }), 4000);
  } finally {
    await limit(browser.close(), 5000);
  }
}

// 0.9.2, as it was pushed. Needs the git history (a shallow clone may not have it).
function oldScript() {
  try {
    return execFileSync("git", ["show", "8cab1da:userscript/chain-queue.user.js"], { cwd: path.join(__dirname, ".."), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

async function run({ script, launch, check, out }) {
  const say = (r) => " (" + (r === "FROZEN" ? r : JSON.stringify(r)) + ")";
  const old = oldScript();
  check(!!old, "0.9.2 found in the git history (else: git fetch --depth=100 origin main)");
  if (old) {
    for (const view of ["faction", "rank", "chain"]) {
      const r = await play(launch, [old, old], view);
      check(r === "FROZEN", "control: 0.9.2 started twice freezes, view " + view + say(r));
    }
    for (const view of ["faction", "rank"]) {
      const r = await play(launch, [RIVAL, old], view);
      check(r === "FROZEN", "control: 0.9.2 against another script freezes, view " + view + say(r));
    }
    const r = await play(launch, [HIDER, old], "faction");
    check(r === "FROZEN", "control: 0.9.2 with boxes that hide freezes" + say(r));
  }
  for (const [view, n] of [["faction", 1], ["faction", 2], ["faction", 3], ["rank", 2], ["chain", 2]]) {
    const r = await play(launch, Array(n).fill(script), view);
    check(r.boxes && r.panels === 1 && r.spot === view, "started " + n + "x, view " + view + ": not frozen, one panel in its spot" + say(r));
  }
  for (const view of ["faction", "rank"]) {
    for (const scripts of [[RIVAL, script], [script, RIVAL]]) {
      // 12 s: past the retry, so a second round of moves is covered too.
      const r = await play(launch, scripts, view, 12000);
      check(r.boxes && r.panels === 1, "another script always takes the spot, view " + view + ", " + (scripts[0] === script ? "we start first" : "it starts first") + ": not frozen, one panel" + say(r));
    }
  }
  for (const scripts of [[HIDER, script], [script, HIDER]]) {
    const r = await play(launch, scripts, "faction", 12000);
    check(r.boxes === true, "boxes that hide when the panel is there, " + (scripts[0] === script ? "we start first" : "it starts first") + ": not frozen, boxes still there" + say(r));
  }
  if (old) {
    for (const view of ["faction", "rank", "chain"]) {
      for (const scripts of [[old, script], [script, old]]) {
        const r = await play(launch, scripts, view, 12000);
        check(r.boxes && r.panels >= 1, "0.9.2 next to 0.9.3, view " + view + ", " + (scripts[0] === old ? "0.9.2" : "0.9.3") + " first: not frozen" + say(r));
      }
    }
  }
}

module.exports = run;
module.exports.play = play;
