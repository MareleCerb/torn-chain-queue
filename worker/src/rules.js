// Chain Queue rules.
// Pure functions only: no I/O, no clock, no randomness. `now` is always passed in.
// The war room calls reduce() for every message, then view() to build what each member sees.
//
// Words used here:
// - slot: one card in the queue. Each upcoming slot maps to one future chain hit.
// - regular slot: a slot from a CAT call, the + button or an admin add. Ordered first come, first served.
// - bonus slot: a slot pinned to a bonus chain number (from CAT's [claim], war mode only).
// - mode: "war" while any member's page shows a war (CAT's war parts), else "chain".
//   Chain mode: no CAT, no enemies. Every card is Outside, bonus numbers come from config.bonusHits.
// - pending: a chain hit that already landed but we do not know who made it yet.

const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const CALL_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const HIT_KEYS_KEPT = 60; // hit report keys kept, to drop repeat reports
const HIT_KEYS_SHOWN = 20; // newest keys sent to scripts, so they skip hits already reported
const ADMIN_ROLES = ["leader", "watcher"];

// ---------- small helpers ----------

export function cleanName(v) {
  return typeof v === "string" && NAME_RE.test(v) ? v : null;
}

export function cleanId(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 1e10 ? n : null;
}

function cleanInt(v, min, max) {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

// A target is "outside" or { id, name } of an enemy member.
export function cleanTarget(t) {
  if (t === "outside") return "outside";
  if (t && typeof t === "object") {
    const id = cleanId(t.id);
    const name = cleanName(t.name);
    if (id && name) return { id, name };
  }
  return undefined;
}

export function isAdmin(role) {
  return ADMIN_ROLES.includes(role);
}

// Role of a player inside their faction.
// leader: Leader and Co-leader, plus players given Full control by name (full control + Settings).
// watcher: Chain watcher, granted by name (position groups are no longer used).
// member: everyone else.
export function roleFor(player, grants, config) {
  const pos = player && player.position;
  const name = player && player.name;
  if (config.roles.fullControl.includes(pos)) return "leader";
  const g = grants || { positions: [], names: [], leaders: [] };
  if ((g.leaders || []).includes(name)) return "leader";
  if ((g.names || []).includes(name)) return "watcher";
  return "member";
}

// Grants of a faction, with the default Full control list if Settings never set one.
// Once a leader saves Settings, their list is used as is (they can remove the defaults).
export function withDefaults(grants, factionId, config) {
  const g = grants || { positions: [], names: [] };
  if (Array.isArray(g.leaders)) return g;
  const defaults = (config.defaultFullControl && config.defaultFullControl[factionId]) || [];
  return { ...g, leaders: [...defaults] };
}

// Chain timer in seconds right now, from the last report. Never below 0.
export function timerNow(chain, now) {
  if (chain.timer == null || chain.at == null) return null;
  return Math.max(0, chain.timer - (now - chain.at) / 1000);
}

// Alert phase from the chain timer.
// getReady at 1:10 (flicker + sound), atRisk at 0:30 (whole panel red).
export function alertFor(chain, now, config) {
  if (!chain.count) return null;
  const t = timerNow(chain, now);
  // Timer at 0: the chain is over. No alarm, the queue waits for the next chain.
  if (t == null || t <= 0) return null;
  if (t <= config.timings.alarmAt) return "atRisk";
  if (t <= config.timings.flickerAt) return "getReady";
  return null;
}

// How many cards the panel shows for q queued slots.
// Under 10: min(max(q + 2, 5), 10). From 10: every card (plus a "Queue full" card drawn by the client).
export function cardsToShow(q, config) {
  const { min, max, buffer } = config.slots;
  if (q >= max) return q;
  return Math.min(Math.max(q + buffer, min), max);
}

export function initialState() {
  return {
    version: 0,
    seq: 0,
    chain: { count: null, timer: null, at: null, nextBonus: null, claimer: null },
    slots: [],
    calls: {},
    targets: {},
    hospUntil: {},
    enemyNames: {},
    pending: [],
    hits: [],
    hitKeys: [],
    health: {},
    alert: null,
    lastActivity: null,
    mode: "chain",
    warSeenAt: null,
    forceMode: null, // set by Full control: "war" or "chain" stays until someone picks Auto (kept through Clear and the 12 h wipe)
    lastMove: null, // last card moved by hand: { id, n }, n goes up by one each time
  };
}

function newSlot(state, fields) {
  state.seq += 1;
  return {
    id: "s" + state.seq,
    owner: null,
    target: "outside",
    source: "plus",
    callId: null,
    bonusN: null,
    pendingN: null,
    graceUntil: null,
    claimAt: null,
    hospWait: false,
    takenBy: null,
    lostVs: null,
    missed: 0,
    manual: false,
    ...fields,
  };
}

// Regular slots still waiting for their turn, in queue order.
function upcomingRegular(state) {
  return state.slots.filter((s) => s.bonusN == null && s.pendingN == null);
}

function removeSlot(state, id) {
  state.slots = state.slots.filter((s) => s.id !== id);
}

// ---------- message handlers ----------

// CAT calls seen on the page. The list is complete (every call in the faction).
// New call: join at the end with that target. Same caller inside the 10 s grace: keep the spot.
// Call gone: the card keeps its spot with an empty target for 10 s, then leaves.
// Every new call is a claim: if its target is in hospital, the hospital check runs (see settle).
function applyCalls(state, ev, now, config) {
  if (!Array.isArray(ev.calls)) return "bad_calls";
  const seen = new Map();
  for (const c of ev.calls.slice(0, 200)) {
    const callId = typeof c.callId === "string" && CALL_ID_RE.test(c.callId) ? c.callId : null;
    const caller = cleanName(c.caller);
    const target = cleanTarget({ id: c.targetId, name: c.targetName });
    if (callId && caller && target) seen.set(callId, { caller, targetId: target.id, targetName: target.name });
  }

  // Calls that disappeared.
  for (const [callId, old] of Object.entries(state.calls)) {
    if (seen.has(callId)) continue;
    for (const s of state.slots) {
      if (s.callId !== callId) continue;
      s.callId = null;
      // Only a card still on the called target loses it. A card the member set to Outside stays as is.
      const onCalledTarget = s.target && s.target !== "outside" && s.target.id === old.targetId;
      if (onCalledTarget && s.bonusN == null && s.pendingN == null) {
        s.target = null;
        s.graceUntil = now + config.timings.graceMs;
      }
    }
  }

  // New calls, or a call that changed target.
  for (const [callId, c] of seen) {
    const old = state.calls[callId];
    if (old && old.targetId === c.targetId && old.caller === c.caller) continue;
    const target = { id: c.targetId, name: c.targetName };
    const slot =
      state.slots.find((s) => s.callId === callId) ||
      state.slots.find((s) => s.owner === c.caller && s.graceUntil != null && s.target == null);
    if (slot) {
      slot.callId = callId;
      slot.target = target;
      slot.graceUntil = null;
      slot.lostVs = null;
      slot.claimAt = now;
      slot.hospWait = false;
    } else {
      state.slots.push(newSlot(state, { owner: c.caller, target, source: "call", callId, claimAt: now }));
    }
  }

  state.calls = Object.fromEntries(seen);
  return null;
}

// Chain box: count, timer, next bonus and who claimed it.
function applyChain(state, ev, now, config) {
  const count = cleanInt(ev.count, 0, 1e6);
  const timer = Number(ev.timer);
  if (count == null || !Number.isFinite(timer) || timer < 0 || timer > 3600) return "bad_chain";
  const c = state.chain;
  const stale = c.at == null || now - c.at > config.timings.staleChainMs;

  if (c.count == null || stale) {
    // First report, or nobody reported for a long time: resync without touching the queue.
    c.count = count;
    c.timer = timer;
    c.at = now;
  } else if (count > c.count) {
    // Real hits landed. Each new chain number takes one slot.
    const t = timerNow(c, now);
    const due = t != null && t < config.timings.attackAt;
    for (let n = c.count + 1; n <= count; n++) attachPending(state, n, due, now);
    c.count = count;
    c.timer = timer;
    c.at = now;
  } else if (count === c.count) {
    c.timer = timer;
    c.at = now;
  } else {
    // Lower count: a stale page, unless the chain really ended (timer ran out).
    if (timerNow(c, now) === 0) {
      c.count = count;
      c.timer = timer;
      c.at = now;
      for (const p of state.pending) {
        const s = state.slots.find((x) => x.id === p.slotId);
        if (s) s.pendingN = null;
      }
      state.pending = [];
    }
  }

  if ("nextBonus" in ev) applyBonus(state, cleanInt(ev.nextBonus, 1, 1e6), cleanClaimer(ev.claimer));
  return null;
}

// Words CAT can show in the bonus row that are not player names.
const NOT_A_CLAIMER = /^(wait|waiting|unclaimed|claimed|claim|unclaim|none|nobody|loading|pending|soon|you|me|na|n-a)$/i;

// A claimer name from the bonus row, or null if it is one of CAT's words.
export function cleanClaimer(v) {
  const name = cleanName(v);
  return name && !NOT_A_CLAIMER.test(name) ? name : null;
}

// Bonus claimed with CAT's [claim]: pin that chain number to the claimer.
function applyBonus(state, nextBonus, claimer) {
  state.chain.nextBonus = nextBonus;
  state.chain.claimer = claimer;
  const existing = state.slots.find((s) => s.bonusN != null && s.pendingN == null);
  const valid = nextBonus != null && nextBonus > (state.chain.count || 0);
  if (claimer && valid) {
    if (existing && existing.bonusN === nextBonus) {
      existing.owner = claimer;
    } else {
      if (existing) removeSlot(state, existing.id);
      state.slots.push(newSlot(state, { owner: claimer, bonusN: nextBonus, source: "bonus" }));
    }
  } else if (existing) {
    removeSlot(state, existing.id);
  }
}

// One new chain number: it takes the bonus slot pinned to it, or else the first regular slot.
function attachPending(state, n, due, now) {
  const slot =
    state.slots.find((s) => s.bonusN === n && s.pendingN == null) ||
    state.slots.find((s) => s.bonusN == null && s.pendingN == null);
  if (slot) slot.pendingN = n;
  state.pending.push({ n, slotId: slot ? slot.id : null, due, at: now, hitter: null });
}

// Enemy statuses seen on the page.
// Hospital rows also carry `outIn`: seconds left in hospital (the countdown on the page).
function applyTargets(state, ev, now) {
  if (!Array.isArray(ev.targets)) return "bad_targets";
  if (!state.hospUntil) state.hospUntil = {};
  for (const t of ev.targets.slice(0, 200)) {
    const id = cleanId(t.id);
    const status = typeof t.status === "string" ? t.status.slice(0, 24) : null;
    if (id && status) {
      state.targets[id] = status;
      const outIn = Number(t.outIn);
      if (status === "Hospital" && Number.isFinite(outIn) && outIn >= 0 && outIn < 7 * 86400) {
        state.hospUntil[id] = now + Math.round(outIn) * 1000;
      } else {
        delete state.hospUntil[id];
      }
    }
    const name = cleanName(t.name);
    if (id && name) {
      if (!state.enemyNames) state.enemyNames = {};
      state.enemyNames[id] = name;
    }
  }
  return null;
}

// A hit seen in CAT's kill feed or in Recent attacks.
function applyHit(state, ev, now, config) {
  const hitter = cleanName(ev.hitter);
  if (!hitter) return "bad_hit";
  const n = ev.n == null ? null : cleanInt(ev.n, 1, 1e6);
  const target = cleanName(ev.target);

  // Each report carries the key of the line it came from (kill feed line, attack log link).
  // Many members see the same line: only the first report counts.
  const key = typeof ev.key === "string" && ev.key.length <= 200 ? ev.key : null;
  if (!state.hitKeys) state.hitKeys = [];
  if (key) {
    if (state.hitKeys.includes(key)) return null;
    state.hitKeys.push(key);
    if (state.hitKeys.length > HIT_KEYS_KEPT) state.hitKeys = state.hitKeys.slice(-HIT_KEYS_KEPT);
  }

  if (ev.result === "lost") {
    // The owner lost the fight: show "Lost vs target" on their first card.
    const head = displayOrder(state)[0];
    if (head && head.slot && head.slot.owner === hitter) head.slot.lostVs = target || "?";
    return null;
  }

  // Duplicates: many members report the same hit.
  if (n != null) {
    const same = state.hits.find((h) => h.n === n);
    if (same) return null;
  } else {
    const same = state.hits.find(
      (h) => h.n == null && h.hitter === hitter && h.target === target && Math.abs(h.at - now) <= config.timings.hitMatchMs
    );
    if (same) return null;
  }
  state.hits.push({ n, hitter, target, at: now, used: false });
  if (state.hits.length > 100) state.hits = state.hits.slice(-100);
  return null;
}

// Page parts each view should have, per mode. A missing part may mean CAT or Torn changed its layout.
export const HEALTH_PARTS = {
  war: {
    rank: ["chain", "calls", "enemies", "members", "bonus"],
    chain: ["chain", "bonus", "attacks"],
  },
  chain: {
    chain: ["chain", "attacks"],
  },
};

// A member's script says which parts it could not find on the page it is viewing.
// A part stays flagged until any member reports finding it.
function applyHealth(state, ev, player, now) {
  const parts = (HEALTH_PARTS[state.mode || "war"] || {})[ev.view];
  // A report from the other mode's page set (sent just before a switch): ignore it quietly.
  if (!parts && (ev.view === "rank" || ev.view === "chain")) return null;
  if (!parts || !Array.isArray(ev.missing)) return "bad_health";
  if (!state.health) state.health = {};
  const missing = new Set(ev.missing.filter((x) => parts.includes(x)));
  for (const part of parts) {
    if (missing.has(part)) {
      if (!state.health[part]) state.health[part] = { by: (player && player.name) || "?", at: now };
    } else {
      delete state.health[part];
    }
  }
  return null;
}

// War signal from a member's page.
// on: CAT's war parts are on the page. War mode right away.
// off: a page with the chain box but none of CAT's war parts (for a while).
//   Back to chain mode only if nobody said "war is on" for warOffSeconds:
//   one odd page (CAT slow or missing) cannot end the war for everyone.
function applyWar(state, ev, now, config) {
  if (typeof ev.on !== "boolean") return "bad_war";
  // Scripts before v0.9.0 took CAT's bonus row for a war sign (CAT shows it with no war too).
  // Their "war on" is ignored. Newer scripts read Torn's war box and send sig 2.
  if (ev.on && ev.sig !== 2) return null;
  // Mode forced by Full control: pages cannot switch it. Still note when a war was last seen.
  if (state.forceMode) {
    if (ev.on) state.warSeenAt = now;
    return null;
  }
  if (ev.on) {
    state.warSeenAt = now;
    if (state.mode !== "war") state.mode = "war";
    return null;
  }
  const quiet = state.warSeenAt == null || now - state.warSeenAt >= config.timings.warOffSeconds * 1000;
  if (state.mode === "war" && quiet) enterChainMode(state);
  return null;
}

// Full control picks the mode by hand: "war", "chain", or "auto" (back to detection).
// Forced stays until someone picks Auto, through Clear and the 12 h wipe.
function applyMode(state, ev, player, now) {
  if (player.role !== "leader") return "forbidden";
  const force = ev.force;
  if (!["auto", "war", "chain"].includes(force)) return "bad_mode";
  state.forceMode = force === "auto" ? null : force;
  if (force === "war" && state.mode !== "war") {
    state.mode = "war";
    state.warSeenAt = now;
  }
  if (force === "chain" && state.mode === "war") enterChainMode(state);
  // Back to Auto during a war: pages have 10 min (warOffSeconds) to say the war is still on.
  if (force === "auto" && state.mode === "war") state.warSeenAt = now;
  return null;
}

// The war is over. Cards keep their order; enemy targets become Outside. War facts are dropped.
function enterChainMode(state) {
  // Keep the order players see (bonus pins sit on their number), before the pins go away.
  const shown = displayOrder(state).map((x) => x.slot);
  const rest = state.slots.filter((s) => !shown.includes(s));
  const lateBonus = rest.filter((s) => s.pendingN == null).sort((x, y) => x.bonusN - y.bonusN);
  state.slots = [...rest.filter((s) => s.pendingN != null), ...shown, ...lateBonus];
  state.mode = "chain";
  state.warSeenAt = null;
  state.calls = {};
  state.targets = {};
  state.hospUntil = {};
  state.enemyNames = {};
  state.health = {};
  state.chain.nextBonus = null;
  state.chain.claimer = null;
  for (const s of state.slots) {
    if (s.pendingN != null) continue;
    s.target = "outside";
    s.callId = null;
    s.graceUntil = null;
    s.claimAt = null;
    s.hospWait = false;
    s.bonusN = null;
  }
}

// Next bonus number after this chain count (chain mode), or null.
export function nextBonusHit(count, config) {
  return (config.bonusHits || []).find((b) => b > (count || 0)) || null;
}

// + button: join at the end with Outside. A member can hold several spots.
function applyJoin(state, player) {
  state.slots.push(newSlot(state, { owner: player.name, target: "outside", source: "plus" }));
  return null;
}

// A member deletes one of their own cards. Admins can delete any card (admin remove).
function applyLeave(state, ev, player) {
  const slot = state.slots.find((s) => s.id === ev.slotId && s.pendingN == null);
  if (!slot) return "no_slot";
  if (slot.owner !== player.name && !isAdmin(player.role)) return "forbidden";
  removeSlot(state, slot.id);
  return null;
}

// Chain watcher grants set by Leader/Co-leader in Settings.
export function cleanGrants(g) {
  if (!g || typeof g !== "object") return null;
  const list = (v, max, clean) =>
    Array.isArray(v) ? [...new Set(v.map(clean).filter(Boolean))].slice(0, max) : [];
  const pos = (v) => (typeof v === "string" && /^[\w .'&-]{1,40}$/.test(v.trim()) ? v.trim() : null);
  return {
    positions: list(g.positions, 30, pos),
    names: list(g.names, 100, cleanName),
    leaders: list(g.leaders, 50, cleanName),
  };
}

// Change a card's target.
// A member can only switch their own card to Outside. Admins can set any target.
function applySetTarget(state, ev, player) {
  const slot = state.slots.find((s) => s.id === ev.slotId);
  if (!slot) return "no_slot";
  const target = cleanTarget(ev.target);
  if (!target) return "bad_target";
  const own = slot.owner === player.name && target === "outside";
  if (!own && !isAdmin(player.role)) return "forbidden";
  slot.target = target;
  slot.manual = true;
  slot.graceUntil = null;
  slot.claimAt = null;
  slot.hospWait = false;
  slot.lostVs = null;
  return null;
}

// Leader, Co-leader and Chain watchers: reorder, add, remove, change target, clear.
function applyAdmin(state, ev, player) {
  if (!isAdmin(player.role)) return "forbidden";
  switch (ev.action) {
    case "reorder": {
      const slot = upcomingRegular(state).find((s) => s.id === ev.slotId);
      const to = cleanInt(ev.toIndex, 0, 10000);
      if (!slot || to == null) return "bad_reorder";
      slot.hospWait = false; // moved by hand: the hospital rule leaves it there
      removeSlot(state, slot.id);
      const regular = upcomingRegular(state);
      const before = regular[to];
      const at = before ? state.slots.indexOf(before) : state.slots.length;
      state.slots.splice(at, 0, slot);
      // Scripts make this card glow, once per new n.
      state.lastMove = { id: slot.id, n: ((state.lastMove && state.lastMove.n) || 0) + 1 };
      return null;
    }
    case "add": {
      const owner = cleanName(ev.owner);
      const target = ev.target == null ? "outside" : cleanTarget(ev.target);
      if (!owner || !target) return "bad_add";
      state.slots.push(newSlot(state, { owner, target, source: "admin" }));
      return null;
    }
    case "remove": {
      const slot = state.slots.find((s) => s.id === ev.slotId && s.pendingN == null);
      if (!slot) return "no_slot";
      removeSlot(state, slot.id);
      return null;
    }
    case "setTarget":
      return applySetTarget(state, ev, player);
    case "clear": {
      // Wipes the queue and hits. Enemy statuses and names are page facts: they stay.
      const fresh = initialState();
      fresh.version = state.version;
      fresh.seq = state.seq;
      fresh.targets = state.targets;
      fresh.enemyNames = state.enemyNames || {};
      fresh.hospUntil = state.hospUntil || {};
      fresh.health = state.health || {};
      fresh.mode = state.mode || "chain";
      fresh.warSeenAt = state.warSeenAt || null;
      fresh.forceMode = state.forceMode || null;
      fresh.lastMove = state.lastMove || null;
      Object.assign(state, fresh);
      return null;
    }
    default:
      return "bad_action";
  }
}

// ---------- hospital claims ----------

// Seconds left in hospital for an enemy, or null if unknown.
function hospLeft(state, id, now) {
  const until = state.hospUntil && state.hospUntil[id];
  return until == null ? null : Math.max(0, (until - now) / 1000);
}

// Seconds until each upcoming card's turn (when the timer reaches 1:00), by position.
function turnIn(state, i, now, config) {
  const tm = config.timings;
  const t = timerNow(state.chain, now);
  return Math.max(0, (t == null ? 0 : t) - tm.attackAt) + i * (tm.chainResetSeconds - tm.attackAt);
}

// A member who calls a target in hospital joins at the end, like everyone.
// If the target is still in hospital when that turn comes, the card moves back behind the next
// ready card, again and again, until its turn comes after the target is out.
// Not enough cards behind it: it stays last (the card shows when the target is out).
// A target that goes to hospital later does not move the card (it only gets a tag).
function placeHospitalClaims(state, now, config) {
  const tm = config.timings;
  for (const s of state.slots) {
    const enemy = s.target && s.target !== "outside" ? s.target.id : null;
    const status = enemy ? state.targets[enemy] : null;
    if (s.claimAt != null) {
      if (status === "Hospital" && hospLeft(state, enemy, now) > 0) {
        s.hospWait = true;
        s.claimAt = null;
      } else if (status != null || !enemy || now - s.claimAt >= tm.claimCheckMs) {
        s.claimAt = null;
      }
    }
    if (s.hospWait && !(status === "Hospital" && hospLeft(state, enemy, now) > 0)) s.hospWait = false;
  }
  if (timerNow(state.chain, now) == null && !state.chain.count) return;

  for (let guard = 0; guard < 500; guard++) {
    const order = displayOrder(state);
    let moved = false;
    for (let i = 0; i < order.length; i++) {
      const s = order[i].slot;
      if (!s.hospWait || s.bonusN != null) continue;
      if (turnIn(state, i, now, config) >= hospLeft(state, s.target.id, now)) continue;
      // The next ready card (not waiting on a hospital itself) goes ahead of it.
      // Waiting cards keep their own order.
      const regular = upcomingRegular(state);
      const from = regular.indexOf(s);
      const next = regular.slice(from + 1).find((x) => !x.hospWait);
      if (!next) continue;
      removeSlot(state, next.id);
      state.slots.splice(state.slots.indexOf(s), 0, next);
      moved = true;
      break;
    }
    if (!moved) return;
  }
}

// ---------- settle: time based rules, run after every message and on alarms ----------

// Un-call grace over: the empty card leaves.
function expireGraces(state, now) {
  state.slots = state.slots.filter((s) => !(s.graceUntil != null && s.target == null && now >= s.graceUntil));
}

function settle(state, now, config) {
  const tm = config.timings;
  expireGraces(state, now);

  // Hits we were waiting on.
  for (const p of [...state.pending]) {
    if (p.hitter == null) {
      const match =
        state.hits.find((h) => h.n === p.n) ||
        state.hits.find((h) => h.n == null && !h.used && Math.abs(h.at - p.at) <= tm.hitMatchMs);
      if (match) {
        p.hitter = match.hitter;
        if (match.n == null) match.used = true;
      }
    }
    if (p.hitter != null || now - p.at >= tm.hitWaitMs) finishPending(state, p, config);
  }

  // Bonus slot follows the claimer's CAT call target (Outside if no call),
  // until someone sets its target by hand.
  for (const s of state.slots) {
    if (s.bonusN == null || s.manual || s.pendingN != null) continue;
    const c = Object.values(state.calls).find((x) => x.caller === s.owner);
    s.target = c ? { id: c.targetId, name: c.targetName } : "outside";
  }

  placeHospitalClaims(state, now, config);

  // Delete after a long silence: nothing reported for idleWipeHours (war over, or chain ended).
  if (state.lastActivity != null && now - state.lastActivity >= tm.idleWipeHours * 3600 * 1000) {
    const fresh = initialState();
    fresh.version = state.version;
    fresh.seq = state.seq;
    // A forced mode outlives the wipe (only Auto ends it).
    if (state.forceMode) {
      fresh.forceMode = state.forceMode;
      fresh.mode = state.forceMode;
    }
    Object.assign(state, fresh);
  }

  state.alert = alertFor(state.chain, now, config);
}

// Close one landed hit.
// Owner hit (or nobody named after the wait): the slot is done.
// Someone else hit: the slot number is used, but the owner stays first. "taken by X".
// If the owner was already due (timer under 1:00), it counts as a missed turn.
function finishPending(state, p, config) {
  state.pending = state.pending.filter((x) => x !== p);
  for (const s of state.slots) {
    s.takenBy = null;
    s.lostVs = null;
  }
  const slot = state.slots.find((s) => s.id === p.slotId);
  if (!slot) return;
  const hitter = p.hitter;
  const ownerHit = hitter == null ? config.unknownHitterIsOwner : hitter === slot.owner;
  if (ownerHit || slot.bonusN != null) {
    removeSlot(state, slot.id);
    return;
  }
  slot.pendingN = null;
  slot.takenBy = hitter;
  if (p.due) slot.missed += 1;
}

// ---------- reduce ----------

// Parts of the state that members see. Used to know if a broadcast is needed.
function fingerprint(state) {
  return JSON.stringify([
    state.slots,
    state.chain.count,
    state.chain.nextBonus,
    state.chain.claimer,
    state.alert,
    state.targets,
    state.hospUntil,
    state.health,
    state.mode,
    state.forceMode || null,
    state.warSeenAt,
    state.lastMove || null,
  ]);
}

// Apply one message. Returns { state, changed, error }.
// ctx: { now, player: { name, role }, config }
export function reduce(prev, ev, ctx) {
  const { now, player, config } = ctx;
  const state = structuredClone(prev);
  const before = fingerprint(prev);
  const timerBefore = timerNow(prev.chain, now);
  let error = null;

  // Expire graces first, so a call that comes after the 5 s cannot rescue the old spot.
  expireGraces(state, now);

  switch (ev && ev.type) {
    case "hello":
    case "tick":
      break;
    case "calls":
      error = applyCalls(state, ev, now, config);
      break;
    case "chain":
      error = applyChain(state, ev, now, config);
      break;
    case "targets":
      error = applyTargets(state, ev, now);
      break;
    case "hit":
      error = applyHit(state, ev, now, config);
      break;
    case "join":
      error = applyJoin(state, player);
      break;
    case "setTarget":
      error = applySetTarget(state, ev, player);
      break;
    case "leave":
      error = applyLeave(state, ev, player);
      break;
    case "admin":
      error = applyAdmin(state, ev, player);
      break;
    case "health":
      error = applyHealth(state, ev, player, now);
      break;
    case "war":
      error = applyWar(state, ev, now, config);
      break;
    case "mode":
      error = applyMode(state, ev, player, now);
      break;
    default:
      error = "bad_type";
  }

  if (error) return { state: prev, changed: false, error };
  if (ev.type !== "tick") state.lastActivity = now;
  settle(state, now, config);

  const timerAfter = timerNow(state.chain, now);
  const drift = timerBefore != null && timerAfter != null && Math.abs(timerAfter - timerBefore) > 2;
  const changed = fingerprint(state) !== before || drift || (timerBefore == null) !== (timerAfter == null);
  if (changed) state.version += 1;
  return { state, changed, error: null };
}

// Next time the room must wake up on its own (grace end, hit wait, alert phase, idle wipe).
export function nextDeadline(state, now, config) {
  const tm = config.timings;
  const times = [];
  for (const s of state.slots) if (s.graceUntil != null) times.push(s.graceUntil);
  for (const p of state.pending) times.push(p.at + tm.hitWaitMs);
  const c = state.chain;
  if (c.count && c.timer != null && c.at != null) {
    for (const mark of [tm.flickerAt, tm.alarmAt]) {
      const at = c.at + (c.timer - mark) * 1000;
      if (at > now) times.push(at);
    }
  }
  if (state.lastActivity != null) times.push(state.lastActivity + tm.idleWipeHours * 3600 * 1000);
  const future = times.filter((t) => t > now);
  return future.length ? Math.min(...future) : null;
}

// ---------- view: what one member sees ----------

// Upcoming slots with their chain numbers. Bonus slots sit on their pinned number.
function displayOrder(state) {
  const count = state.chain.count || 0;
  const regular = upcomingRegular(state);
  const pinned = new Map();
  for (const s of state.slots) if (s.bonusN != null && s.pendingN == null && s.bonusN > count) pinned.set(s.bonusN, s);
  const list = [];
  let n = count + 1;
  let ri = 0;
  while (ri < regular.length) {
    const b = pinned.get(n);
    list.push({ n, slot: b || regular[ri] });
    if (!b) ri += 1;
    n += 1;
  }
  return list;
}

export function view(state, me, now, config) {
  const tm = config.timings;
  const c = state.chain;
  const t = timerNow(c, now);
  const list = displayOrder(state);
  const queued = list.length;
  const full = queued >= config.slots.max;
  const shown = cardsToShow(queued, config);

  const count = c.count || 0;
  const pinned = new Map();
  for (const s of state.slots) if (s.bonusN != null && s.pendingN == null && s.bonusN > count) pinned.set(s.bonusN, s);
  let n = count + 1 + list.length;
  while (list.length < shown) {
    list.push({ n, slot: pinned.get(n) || null });
    n += 1;
  }

  const chainMode = (state.mode || "chain") === "chain";
  // No chain running (count 0, or the timer ran out): the queue waits. No timers, no alarms.
  const standby = !c.count || t == null || t <= 0;
  const bonusHits = new Set(config.bonusHits || []);
  const cards = list.map(({ n, slot }, i) => {
    const flags = [];
    // War mode: CAT's next bonus and claimed bonus slots. Chain mode: Torn's bonus numbers.
    if (chainMode ? bonusHits.has(n) : n === c.nextBonus || (slot && slot.bonusN != null)) flags.push("bonus");
    let card;
    if (!slot) {
      flags.push("empty");
      card = { n, id: null, owner: null, target: null, flags };
    } else {
      const enemy = slot.target && slot.target !== "outside" ? slot.target.id : null;
      const status = enemy ? state.targets[enemy] : null;
      const busy = status != null && !config.availableStatuses.includes(status);
      if (busy) flags.push("targetBusy");
      if (slot.takenBy) flags.push("taken");
      if (slot.lostVs) flags.push("lost");
      if (slot.missed >= tm.afkAfterMisses) flags.push("afk");
      if (slot.graceUntil != null && slot.target == null) flags.push("grace");
      card = {
        n,
        id: slot.id,
        owner: slot.owner,
        target: slot.target,
        flags,
        pinned: slot.bonusN != null,
        missed: slot.missed,
        takenBy: slot.takenBy,
        lostVs: slot.lostVs,
        graceMs: slot.graceUntil != null ? Math.max(0, slot.graceUntil - now) : null,
        targetStatus: busy ? status : null,
        targetOutIn: busy && status === "Hospital" ? roundOrNull(hospLeft(state, enemy, now)) : null,
        hospWait: !!slot.hospWait,
      };
    }
    // Nobody ready for the next hit: anyone can take it with an outside hit.
    if (i === 0 && (!slot || flags.includes("afk"))) flags.push("outsideNeeded");
    if (!full && !standby) {
      card.eta = Math.round(Math.max(0, t - tm.attackAt) + i * (tm.chainResetSeconds - tm.attackAt));
    }
    return card;
  });

  const bonus = [...pinned.values()][0];
  return {
    type: "state",
    version: state.version,
    configVersion: config.version,
    asOf: now,
    mode: chainMode ? "chain" : "war",
    // "war" or "chain" when Full control forced the mode, null when detected automatically.
    forced: state.forceMode || null,
    chain: {
      count: c.count,
      timer: t == null ? null : Math.round(t * 10) / 10,
      nextBonus: chainMode ? nextBonusHit(c.count, config) : c.nextBonus,
      claimer: chainMode ? null : c.claimer,
      standby,
    },
    alert: state.alert,
    queued,
    full,
    slots: cards,
    lastMove: state.lastMove || null,
    bonus: bonus ? { n: bonus.bonusN, owner: bonus.owner } : null,
    you: me ? { name: me.name, role: me.role } : null,
    // Leader and Chain watchers pick a card's target from this list (plus Outside).
    enemies: me && isAdmin(me.role) && !chainMode ? enemyList(state, config) : undefined,
    // Page parts some member could not read (Leader and Chain watchers only).
    health: me && isAdmin(me.role) ? healthList(state, now) : undefined,
    // What the worker already knows from the page, so scripts skip reports that would change nothing.
    seen: seenSummary(state, now),
  };
}

// Calls as one string, so a script can compare its page with the worker in one step.
// The member script has the same function (Readers.callsKey): keep both the same.
export function callsKey(calls) {
  return calls
    .map((c) => c.callId + ":" + c.targetId + ":" + c.caller)
    .sort()
    .join(",");
}

function seenSummary(state, now) {
  const hosp = {};
  for (const [id, until] of Object.entries(state.hospUntil || {})) hosp[id] = Math.max(0, Math.round((until - now) / 1000));
  return {
    calls: callsKey(Object.entries(state.calls || {}).map(([callId, c]) => ({ callId, ...c }))),
    targets: state.targets || {},
    hosp,
    hits: (state.hitKeys || []).slice(-HIT_KEYS_SHOWN),
    missing: Object.keys(state.health || {}),
    mode: state.mode || "chain",
    // Mode forced by Full control: scripts stop sending war reports (the worker ignores them).
    forced: state.forceMode || null,
    // Seconds since a member last said "war is on" (null: never). Scripts refresh it during a war.
    warAgo: state.warSeenAt == null ? null : Math.max(0, Math.round((now - state.warSeenAt) / 1000)),
  };
}

function healthList(state, now) {
  return Object.entries(state.health || {}).map(([part, h]) => ({ part, by: h.by, ago: Math.round((now - h.at) / 1000) }));
}

function roundOrNull(x) {
  return x == null ? null : Math.round(x);
}

function enemyList(state, config) {
  const names = state.enemyNames || {};
  return Object.keys(names)
    .map((id) => {
      const status = state.targets[id] || null;
      return { id: Number(id), name: names[id], status, ok: status == null || config.availableStatuses.includes(status) };
    })
    .sort((a, b) => (a.ok === b.ok ? a.name.localeCompare(b.name) : a.ok ? -1 : 1));
}
