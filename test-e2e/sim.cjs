// A fake war page with a small world behind it (chain, enemies, calls, kill feed).
// Node changes the world, then every page is made to match it, like Torn updates each member's page.
// Used by budget.cjs and stress.cjs.
const ENEMIES = 20;

// ---------- the fake war page ----------
const PAGE_HTML = `<html><head></head><body>
<div class="chain-box"><span class="chain-box-center-stat">100</span><span class="chain-box-timeleft">04:59</span></div>
<div id="cat-bonus-claim-row">Next bonus (250): unclaimed [claim]</div>
<div id="cat-war-status-bar">War: on</div>
<div id="cat-kf"></div>
<div class="faction-war"><ul id="ours"></ul><ul id="enemies"></ul></div>
</body></html>`;

// The chain view with no war (v0.8.0 chain mode): chain box and Recent attacks only, nothing from CAT.
const CHAIN_PAGE_HTML = `<html><head></head><body>
<div class="chain-box"><span class="chain-box-center-stat">100</span><span class="chain-box-timeleft">04:59</span></div>
<div class="chain-attacks-title">Recent attacks</div><ul class="chain-attacks-list"></ul>
</body></html>`;

// Runs in each page: makes the page match the world, changing only what differs (like Torn does).
const APPLY = `window.__apply = (w) => {
  const set = (el, t) => { if (el.textContent !== t) el.textContent = t; };
  const attr = (el, k, v) => { if (v == null) { if (el.hasAttribute(k)) el.removeAttribute(k); } else if (el.getAttribute(k) !== v) el.setAttribute(k, v); };
  const mmss = (s) => String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  const hms = (s) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((x) => String(x).padStart(2, "0")).join(":");
  set(document.querySelector(".chain-box-center-stat"), String(w.count));
  set(document.querySelector(".chain-box-timeleft"), mmss(Math.max(0, w.timer)));
  const ours = document.getElementById("ours");
  if (!ours) return; // chain view: only the chain box
  if (!ours.children.length) ours.innerHTML = w.members.map((n) => '<li class="your"><span class="honor-text">' + n + '</span></li>').join("");
  const ul = document.getElementById("enemies");
  if (!ul.children.length) ul.innerHTML = w.enemies.map((e) =>
    '<li class="enemy" data-cat-uid="' + e.id + '" data-cat-status="online"><span class="honor-text">' + e.name +
    '</span><div class="status okay">Okay</div><button class="call-button" data-call-state="none:locked"></button></li>').join("");
  for (const e of w.enemies) {
    const li = ul.querySelector('[data-cat-uid="' + e.id + '"]');
    const st = li.querySelector(".status");
    const cls = "status " + e.status.toLowerCase();
    if (st.className !== cls) st.className = cls;
    set(st, e.status === "Hospital" ? hms(e.outIn) : e.status === "Traveling" ? "Traveling" : "Okay");
    const b = li.querySelector(".call-button");
    const c = w.calls.find((x) => x.targetId === e.id);
    attr(b, "data-call-state", c ? "other:" + c.caller + ":" + c.callId + ":online" : "none:locked");
    attr(b, "data-cached-member-id", c ? String(e.id) : null);
    attr(b, "data-cached-member-name", c ? e.name : null);
  }
  const kf = document.getElementById("cat-kf");
  const have = kf.children.length;
  for (const k of w.feed.slice(have)) {
    const d = document.createElement("div");
    d.className = "cat-kf-line";
    d.innerHTML = '<span class="cat-kf-tag">HIT</span><span class="cat-kf-thief">' + k.hitter + '</span> <span class="cat-kf-victim">' +
      k.target + "'s</span><span class=\\"cat-kf-target\\">" + k.target + '</span><span class="cat-kf-ago" data-ts="' + k.ts + '">now</span>';
    kf.appendChild(d);
  }
};`;

// ---------- the world ----------
function newWorld() {
  return {
  count: 100,
  timer: 299,
  members: Array.from({ length: 20 }, (_, i) => "Sim" + (i + 1)),
  enemies: Array.from({ length: ENEMIES }, (_, i) => ({ id: 5001 + i, name: "Foe" + (i + 1), status: "Okay", outIn: 0 })),
  calls: [],
  feed: [],
  };
}
const world = newWorld();
let callSeq = 0;
const pick = (a) => a[Math.floor(Math.random() * a.length)];

function tickWorld() {
  world.timer = Math.max(0, world.timer - 1);
  for (const e of world.enemies) {
    if (e.status === "Hospital") {
      e.outIn -= 1;
      if (e.outIn <= 0) e.status = "Okay";
    }
  }
}
function hit() {
  const c = world.calls[0];
  const hitter = c ? c.caller : pick(world.members);
  world.count += 1;
  world.timer = 299;
  world.feed.push({ hitter, target: c ? world.enemies.find((e) => e.id === c.targetId).name : "Outsider", ts: Date.now() });
  if (c) world.calls.shift();
}
function enemyChange() {
  const e = pick(world.enemies);
  if (e.status === "Okay") {
    if (Math.random() < 0.7) {
      e.status = "Hospital";
      e.outIn = 600 + Math.floor(Math.random() * 1800);
    } else e.status = "Traveling";
  } else e.status = "Okay";
}
function callChange() {
  const free = world.members.filter((m) => !world.calls.some((c) => c.caller === m));
  if (world.calls.length > 6 || (world.calls.length && Math.random() < 0.3)) {
    world.calls.splice(Math.floor(Math.random() * world.calls.length), 1);
    return;
  }
  const targets = world.enemies.filter((e) => e.status === "Okay" && !world.calls.some((c) => c.targetId === e.id));
  if (!free.length || !targets.length) return;
  const t = pick(targets);
  world.calls.push({ caller: pick(free), callId: "cid-" + ++callSeq, targetId: t.id });
}


module.exports = { PAGE_HTML, CHAIN_PAGE_HTML, APPLY, world, tickWorld, hit, enemyChange, callChange, pick };
