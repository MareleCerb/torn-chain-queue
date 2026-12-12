import { describe, it, expect } from "vitest";
import { CONFIG } from "../src/config.js";
import {
  initialState,
  reduce,
  view,
  cardsToShow,
  roleFor,
  alertFor,
  nextDeadline,
  timerNow,
  cleanGrants,
  withDefaults,
} from "../src/rules.js";

// ---------- helpers ----------

const T0 = 1_000_000_000;
// These tests play during a war (CAT on the page). Chain mode has its own tests.
// Hold style (one hit at 1:00): Push has its own tests.
const warRoom = () => ({ ...initialState(), mode: "war", warSeenAt: T0, warStyle: "hold" });
const KIWI = { name: "KiwiGuy26", role: "member" };
const HASHUL = { name: "Hashul", role: "member" };
const ROELER = { name: "RoelerNL", role: "member" };
const BOSS = { name: "Boss", role: "leader" };
const WATCHER = { name: "Watch", role: "watcher" };

function run(state, ev, now = T0, player = KIWI) {
  const r = reduce(state, ev, { now, player, config: CONFIG });
  return r;
}

function apply(state, ev, now = T0, player = KIWI) {
  const r = run(state, ev, now, player);
  if (r.error) throw new Error("unexpected error " + r.error);
  return r.state;
}

function call(callId, caller, targetId, targetName) {
  return { callId, caller, targetId, targetName };
}

// Grouped open slots (v0.9.8) back to one entry per place.
function flat(slots) {
  return slots.flatMap((c) => (c.count ? Array.from({ length: c.count }, (_, j) => ({ ...c, n: c.n + j })) : [c]));
}

function owners(state) {
  return view(state, null, T0, CONFIG)
    .slots.filter((c) => c.owner)
    .map((c) => c.owner);
}

// Room with a live chain at count 217, timer 3:00.
function liveRoom(now = T0) {
  return apply(warRoom(), { type: "chain", count: 217, timer: 180 }, now);
}

// ---------- tests ----------

describe("join via CAT Call", () => {
  it("adds the caller at the end with that target", () => {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, {
      type: "calls",
      calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale"), call("c2", "Hashul", 4299724, "Sk8trix")],
    });
    expect(s.slots.map((x) => [x.owner, x.target.name])).toEqual([
      ["KiwiGuy26", "OynxVale"],
      ["Hashul", "Sk8trix"],
    ]);
  });

  it("does not add the same call twice when many members report it", () => {
    let s = liveRoom();
    const calls = [call("c1", "KiwiGuy26", 4436707, "OynxVale")];
    s = apply(s, { type: "calls", calls }, T0, KIWI);
    s = apply(s, { type: "calls", calls }, T0 + 100, HASHUL);
    s = apply(s, { type: "calls", calls }, T0 + 200, ROELER);
    expect(s.slots).toHaveLength(1);
  });

  it("is still added when the queue is full (no cap)", () => {
    let s = liveRoom();
    for (let i = 0; i < 12; i++) s = apply(s, { type: "join" }, T0, { name: "P" + i, role: "member" });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    expect(s.slots).toHaveLength(13);
    expect(s.slots[12].owner).toBe("KiwiGuy26");
  });

  it("rejects malformed calls quietly", () => {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: [call("bad id!", "x", 1, "y"), call("c1", "<script>", 1, "y")] });
    expect(s.slots).toHaveLength(0);
  });
});

describe("join via + button", () => {
  it("adds the player at the end with Outside", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, HASHUL);
    expect(s.slots[0]).toMatchObject({ owner: "Hashul", target: "outside", source: "plus" });
  });

  it("lets the same member hold several spots", () => {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "join" }, T0, KIWI);
    expect(owners(s)).toEqual(["KiwiGuy26", "KiwiGuy26", "KiwiGuy26"]);
  });
});

describe("un-call 5 second grace", () => {
  const c1 = [call("c1", "KiwiGuy26", 4436707, "OynxVale")];
  const c2 = [call("c2", "Hashul", 4299724, "Sk8trix")];

  function twoQueued() {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: c1 });
    return apply(s, { type: "calls", calls: [...c1, ...c2] });
  }

  it("keeps the card with an empty target right after the un-call", () => {
    let s = twoQueued();
    s = apply(s, { type: "calls", calls: c2 }, T0 + 1000);
    expect(s.slots[0]).toMatchObject({ owner: "KiwiGuy26", target: null });
    const v = view(s, null, T0 + 1000, CONFIG);
    expect(v.slots[0].flags).toContain("grace");
    expect(v.slots[0].graceMs).toBe(10000);
  });

  it("keeps the spot when a new call comes within 10 seconds", () => {
    let s = twoQueued();
    s = apply(s, { type: "calls", calls: c2 }, T0 + 1000);
    s = apply(s, { type: "calls", calls: [...c2, call("c3", "KiwiGuy26", 555, "NewGuy")] }, T0 + 4000);
    expect(s.slots[0]).toMatchObject({ owner: "KiwiGuy26", target: { id: 555, name: "NewGuy" }, graceUntil: null });
    expect(s.slots).toHaveLength(2);
  });

  it("removes the card after 10 seconds with no new call", () => {
    let s = twoQueued();
    s = apply(s, { type: "calls", calls: c2 }, T0 + 1000);
    s = apply(s, { type: "tick" }, T0 + 9000);
    expect(owners(s)).toEqual(["KiwiGuy26", "Hashul"]);
    s = apply(s, { type: "tick" }, T0 + 11000);
    expect(owners(s)).toEqual(["Hashul"]);
  });

  it("a late call after the grace joins at the end", () => {
    let s = twoQueued();
    s = apply(s, { type: "calls", calls: c2 }, T0 + 1000);
    s = apply(s, { type: "calls", calls: [...c2, call("c3", "KiwiGuy26", 555, "NewGuy")] }, T0 + 12000);
    expect(owners(s)).toEqual(["Hashul", "KiwiGuy26"]);
  });

  it("does not touch a card already switched to Outside", () => {
    let s = twoQueued();
    s = apply(s, { type: "setTarget", slotId: s.slots[0].id, target: "outside" }, T0, KIWI);
    s = apply(s, { type: "calls", calls: c2 }, T0 + 1000);
    s = apply(s, { type: "tick" }, T0 + 15000);
    expect(s.slots[0]).toMatchObject({ owner: "KiwiGuy26", target: "outside" });
  });

  it("the room wakes up at the end of the grace", () => {
    let s = twoQueued();
    s = apply(s, { type: "calls", calls: c2 }, T0 + 1000);
    expect(nextDeadline(s, T0 + 1000, CONFIG)).toBe(T0 + 11000);
  });
});

describe("Outside button on own card", () => {
  it("switches the member's own card to Outside", () => {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "setTarget", slotId: s.slots[0].id, target: "outside" }, T0, KIWI);
    expect(s.slots[0].target).toBe("outside");
  });

  it("refuses to switch someone else's card", () => {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    const r = run(s, { type: "setTarget", slotId: s.slots[0].id, target: "outside" }, T0, HASHUL);
    expect(r.error).toBe("forbidden");
  });

  it("refuses a member picking an enemy target through the worker", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    const r = run(s, { type: "setTarget", slotId: s.slots[0].id, target: { id: 9, name: "X" } }, T0, KIWI);
    expect(r.error).toBe("forbidden");
  });
});

describe("bonus slot from CAT [claim]", () => {
  it("pins the bonus chain number to the claimer", () => {
    let s = apply(warRoom(), { type: "chain", count: 247, timer: 200, nextBonus: 250, claimer: "Hashul" });
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "join" }, T0, ROELER);
    s = apply(s, { type: "join" }, T0, BOSS);
    const v = view(s, null, T0, CONFIG);
    expect(v.slots.slice(0, 4).map((c) => [c.n, c.owner])).toEqual([
      [248, "KiwiGuy26"],
      [249, "RoelerNL"],
      [250, "Hashul"],
      [251, "Boss"],
    ]);
    expect(v.slots[2].flags).toContain("bonus");
    // Claimed bonus cards are pinned (cannot be dragged); regular cards are not.
    expect(v.slots.slice(0, 4).map((c) => c.pinned)).toEqual([false, false, true, false]);
  });

  it("marks an empty bonus slot as bonus too", () => {
    const s = apply(warRoom(), { type: "chain", count: 248, timer: 200, nextBonus: 250, claimer: null });
    const v = view(s, null, T0, CONFIG);
    expect(v.slots.find((c) => c.n === 250).flags).toEqual(["bonus", "empty"]);
  });

  it("moves the bonus to a new claimer and drops it when unclaimed", () => {
    let s = apply(warRoom(), { type: "chain", count: 247, timer: 200, nextBonus: 250, claimer: "Hashul" });
    s = apply(s, { type: "chain", count: 247, timer: 199, nextBonus: 250, claimer: "RoelerNL" });
    expect(s.slots.filter((x) => x.bonusN).map((x) => x.owner)).toEqual(["RoelerNL"]);
    s = apply(s, { type: "chain", count: 247, timer: 198, nextBonus: 250, claimer: null });
    expect(s.slots.filter((x) => x.bonusN)).toHaveLength(0);
  });

  it("the bonus hit uses the bonus slot, not the head of the queue", () => {
    let s = apply(warRoom(), { type: "chain", count: 249, timer: 200, nextBonus: 250, claimer: "Hashul" });
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "hit", n: 250, hitter: "Hashul" }, T0 + 1000);
    s = apply(s, { type: "chain", count: 250, timer: 300 }, T0 + 1000);
    expect(owners(s)).toEqual(["KiwiGuy26"]);
  });
});

describe("bonus slot follows the claimer's CAT target", () => {
  function claimed() {
    return apply(warRoom(), { type: "chain", count: 247, timer: 200, nextBonus: 250, claimer: "Hashul" });
  }
  const bonusSlot = (s) => s.slots.find((x) => x.bonusN);

  it("is Outside when the claimer has no call", () => {
    expect(bonusSlot(claimed()).target).toBe("outside");
  });

  it("uses the claimer's call target, and follows when it changes", () => {
    let s = apply(claimed(), { type: "calls", calls: [call("c9", "Hashul", 4299724, "Sk8trix")] });
    expect(bonusSlot(s).target).toEqual({ id: 4299724, name: "Sk8trix" });
    s = apply(s, { type: "calls", calls: [call("c9", "Hashul", 777, "Other")] });
    expect(bonusSlot(s).target).toEqual({ id: 777, name: "Other" });
    s = apply(s, { type: "calls", calls: [] });
    expect(bonusSlot(s).target).toBe("outside");
  });

  it("keeps its target when that target goes to hospital (tag only)", () => {
    let s = apply(claimed(), { type: "calls", calls: [call("c9", "Hashul", 4299724, "Sk8trix")] });
    s = apply(s, { type: "targets", targets: [{ id: 4299724, status: "Hospital", outIn: 300 }] });
    expect(bonusSlot(s).target).toEqual({ id: 4299724, name: "Sk8trix" });
  });

  it("keeps a target set by hand", () => {
    let s = apply(claimed(), { type: "calls", calls: [call("c9", "Hashul", 4299724, "Sk8trix")] });
    s = apply(s, { type: "setTarget", slotId: bonusSlot(s).id, target: "outside" }, T0, HASHUL);
    s = apply(s, { type: "calls", calls: [call("c9", "Hashul", 777, "Other")] });
    expect(bonusSlot(s).target).toBe("outside");
  });
});

describe("delete own card", () => {
  function two() {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    return apply(s, { type: "join" }, T0, HASHUL);
  }

  it("a member can delete their own card", () => {
    let s = two();
    s = apply(s, { type: "leave", slotId: s.slots[0].id }, T0, KIWI);
    expect(owners(s)).toEqual(["Hashul"]);
  });

  it("a member cannot delete someone else's card", () => {
    const s = two();
    expect(run(s, { type: "leave", slotId: s.slots[1].id }, T0, KIWI).error).toBe("forbidden");
  });

  it("a Chain watcher can", () => {
    let s = two();
    s = apply(s, { type: "leave", slotId: s.slots[1].id }, T0, WATCHER);
    expect(owners(s)).toEqual(["KiwiGuy26"]);
  });
});

describe("settings grants", () => {
  it("keeps clean positions and names, drops junk and duplicates", () => {
    expect(
      cleanGrants({
        positions: ["Chain command", "Blade master", "Chain command", "<b>x</b>", 5],
        names: ["Hashul", "Hashul", "bad name!"],
        leaders: ["Hashul", "x y"],
      })
    ).toEqual({ positions: ["Chain command", "Blade master"], names: ["Hashul"], leaders: ["Hashul"] });
    expect(cleanGrants(null)).toBeNull();
    expect(cleanGrants({}).leaders).toEqual([]);
  });
});

describe("Full control by name", () => {
  it("a name in the Full control list is a leader (Settings + full control)", () => {
    const grants = { positions: [], names: [], leaders: ["Hashul"] };
    expect(roleFor({ name: "Hashul", position: "Member" }, grants, CONFIG)).toBe("leader");
    expect(roleFor({ name: "KiwiGuy26", position: "Member" }, grants, CONFIG)).toBe("member");
  });

  it("Hashul has Full control in Ethereal Blade by default, as if a leader added him", () => {
    const g = withDefaults(null, 50424, CONFIG);
    expect(g.leaders).toEqual(["Hashul"]);
    expect(roleFor({ name: "Hashul", position: "Member" }, g, CONFIG)).toBe("leader");
    // Old saved grants without the list also get the default.
    expect(withDefaults({ positions: ["Chain command"], names: [] }, 50424, CONFIG).leaders).toEqual(["Hashul"]);
  });

  it("only in Ethereal Blade", () => {
    expect(withDefaults(null, 99999, CONFIG).leaders).toEqual([]);
  });

  it("a leader can remove him: a saved list wins over the default", () => {
    const saved = cleanGrants({ positions: [], names: [], leaders: [] });
    const g = withDefaults(saved, 50424, CONFIG);
    expect(g.leaders).toEqual([]);
    expect(roleFor({ name: "Hashul", position: "Member" }, g, CONFIG)).toBe("member");
  });
});

describe("enemy list for the target dropdown", () => {
  it("admins get enemy names with statuses, available first; members do not", () => {
    let s = warRoom();
    s = apply(s, {
      type: "targets",
      targets: [
        { id: 4436707, status: "Hospital", name: "OynxVale" },
        { id: 3678388, status: "Okay", name: "LockeCole" },
        { id: 2393689, status: "Okay", name: "Master_Insane" },
      ],
    });
    const v = view(s, WATCHER, T0, CONFIG);
    expect(v.enemies.map((e) => e.name)).toEqual(["LockeCole", "Master_Insane", "OynxVale"]);
    expect(v.enemies[2]).toEqual({ id: 4436707, name: "OynxVale", status: "Hospital", ok: false });
    expect(view(s, KIWI, T0, CONFIG).enemies).toBeUndefined();
  });

  it("clear keeps enemy names and statuses", () => {
    let s = warRoom();
    s = apply(s, { type: "targets", targets: [{ id: 3678388, status: "Okay", name: "LockeCole" }] });
    s = apply(s, { type: "join" });
    s = apply(s, { type: "admin", action: "clear" }, T0, BOSS);
    expect(s.slots).toHaveLength(0);
    expect(view(s, BOSS, T0, CONFIG).enemies).toHaveLength(1);
  });
});

describe("hits move the queue", () => {
  function queued() {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "join" }, T0, HASHUL);
    return apply(s, { type: "join" }, T0, ROELER);
  }

  it("owner hits: slot done, queue moves up", () => {
    let s = queued();
    s = apply(s, { type: "hit", n: 218, hitter: "KiwiGuy26" }, T0 + 120000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 120500);
    expect(owners(s)).toEqual(["Hashul", "RoelerNL"]);
    expect(view(s, null, T0 + 120500, CONFIG).slots[0].n).toBe(219);
  });

  it("matches a kill feed hit (no chain number) to the chain hit", () => {
    let s = queued();
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 120000);
    s = apply(s, { type: "hit", n: null, hitter: "KiwiGuy26", target: "OynxVale" }, T0 + 121000);
    expect(owners(s)).toEqual(["Hashul", "RoelerNL"]);
  });

  it("waits a few seconds to learn the hitter, then counts it as the owner's hit", () => {
    let s = queued();
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 120000);
    expect(s.pending).toHaveLength(1);
    expect(owners(s)).toEqual(["Hashul", "RoelerNL"]);
    s = apply(s, { type: "tick" }, T0 + 126000);
    expect(s.pending).toHaveLength(0);
    expect(owners(s)).toEqual(["Hashul", "RoelerNL"]);
  });

  it("several hits at once take several slots", () => {
    let s = queued();
    s = apply(s, { type: "hit", n: 218, hitter: "KiwiGuy26" }, T0 + 1000);
    s = apply(s, { type: "hit", n: 219, hitter: "Hashul" }, T0 + 1000);
    s = apply(s, { type: "chain", count: 219, timer: 300 }, T0 + 1000);
    expect(owners(s)).toEqual(["RoelerNL"]);
  });

  it("ignores a stale lower count from an old page", () => {
    let s = queued();
    s = apply(s, { type: "chain", count: 216, timer: 100 }, T0 + 1000);
    expect(s.chain.count).toBe(217);
  });

  it("resyncs without moving the queue after a long silence", () => {
    let s = queued();
    s = apply(s, { type: "chain", count: 240, timer: 250 }, T0 + 20 * 60 * 1000);
    expect(s.chain.count).toBe(240);
    expect(owners(s)).toEqual(["KiwiGuy26", "Hashul", "RoelerNL"]);
  });

  it("deduplicates the same hit reported by many members", () => {
    let s = queued();
    for (const p of [KIWI, HASHUL, ROELER]) s = apply(s, { type: "hit", n: 218, hitter: "KiwiGuy26" }, T0, p);
    expect(s.hits).toHaveLength(1);
  });
});

describe("steal: someone else hits", () => {
  function queued() {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "join" }, T0, HASHUL);
    s = apply(s, { type: "join" }, T0, ROELER);
    return s;
  }

  it("slot done, owner stays first, card shows taken by X", () => {
    let s = queued();
    // Timer at 3:00, hit lands 10 s later (2:50): before 1:00, so a steal, not a miss.
    s = apply(s, { type: "hit", n: 218, hitter: "RoelerNL" }, T0 + 10000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 10000);
    const v = view(s, null, T0 + 10000, CONFIG);
    expect(v.slots[0]).toMatchObject({ n: 219, owner: "KiwiGuy26", takenBy: "RoelerNL", missed: 0 });
    expect(v.slots[0].flags).toContain("taken");
  });

  it("the hitter used their hit: their own card leaves (v0.9.7, kill feed)", () => {
    let s = queued();
    s = apply(s, { type: "hit", n: 218, hitter: "RoelerNL" }, T0 + 10000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 10000);
    expect(owners(s)).toEqual(["KiwiGuy26", "Hashul"]);
  });

  it("taken by X clears on the next hit", () => {
    let s = queued();
    s = apply(s, { type: "hit", n: 218, hitter: "RoelerNL" }, T0 + 10000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 10000);
    s = apply(s, { type: "hit", n: 219, hitter: "KiwiGuy26" }, T0 + 250000);
    s = apply(s, { type: "chain", count: 219, timer: 300 }, T0 + 250000);
    expect(s.slots.every((x) => x.takenBy == null)).toBe(true);
    expect(owners(s)).toEqual(["Hashul"]);
  });
});

describe("missed turns and AFK", () => {
  function queued() {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    return apply(s, { type: "join" }, T0, HASHUL);
  }

  it("a hit by someone else after 1:00 is a missed turn; owner is not skipped", () => {
    let s = queued();
    // Timer 3:00 at T0. At T0 + 130 s it reads 0:50: the owner was due.
    s = apply(s, { type: "hit", n: 218, hitter: "Hashul" }, T0 + 130000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 130000);
    expect(s.slots[0]).toMatchObject({ owner: "KiwiGuy26", missed: 1 });
    expect(owners(s)[0]).toBe("KiwiGuy26");
  });

  it("two missed turns: AFK tag, still first, never removed", () => {
    let s = queued();
    s = apply(s, { type: "hit", n: 218, hitter: "Hashul" }, T0 + 130000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 130000);
    s = apply(s, { type: "hit", n: 219, hitter: "Hashul" }, T0 + 130000 + 250000);
    s = apply(s, { type: "chain", count: 219, timer: 300 }, T0 + 130000 + 250000);
    const v = view(s, null, T0 + 380000, CONFIG);
    expect(v.slots[0]).toMatchObject({ owner: "KiwiGuy26", missed: 2 });
    expect(v.slots[0].flags).toContain("afk");
    expect(v.slots[0].flags).toContain("outsideNeeded");
  });
});

describe("lost fight", () => {
  it("shows Lost vs target on the owner's card", () => {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "hit", n: null, hitter: "KiwiGuy26", target: "OynxVale", result: "lost" });
    const v = view(s, null, T0, CONFIG);
    expect(v.slots[0].lostVs).toBe("OynxVale");
    expect(v.slots[0].flags).toContain("lost");
  });

  it("ignores a loss by someone who is not first", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "hit", n: null, hitter: "Hashul", target: "X", result: "lost" });
    expect(s.slots[0].lostVs).toBeNull();
  });
});

describe("target not available: warning tag, no switch", () => {
  it("v0.9.7: a target that goes to hospital later: the card waits for its spot, keeps its target", () => {
    let s = liveRoom();
    s = apply(s, {
      type: "calls",
      calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale"), call("c2", "Hashul", 4299724, "Sk8trix")],
    });
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Okay" }, { id: 4299724, status: "Okay" }] });
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Hospital", outIn: 900 }] });
    s = apply(s, { type: "join" }, T0, ROELER);
    expect(owners(s)).toEqual(["Hashul", "RoelerNL", "KiwiGuy26"]);
    const v = view(s, null, T0, CONFIG);
    const kiwi = v.slots.find((c) => c.owner === "KiwiGuy26");
    expect(kiwi).toMatchObject({ target: { id: 4436707, name: "OynxVale" }, targetStatus: "Hospital", targetOutIn: 900, hospWait: true });
    expect(kiwi.flags).toContain("targetBusy");
    expect(v.slots[0].flags).not.toContain("targetBusy");
  });

  it("a target abroad, traveling or in jail keeps the target with a tag", () => {
    let s = liveRoom();
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Abroad" }, { id: 4299724, status: "Jail" }] });
    s = apply(s, {
      type: "calls",
      calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale"), call("c2", "Hashul", 4299724, "Sk8trix")],
    });
    s = apply(s, { type: "join" }, T0, ROELER);
    expect(owners(s)).toEqual(["KiwiGuy26", "Hashul", "RoelerNL"]);
    const v = view(s, null, T0, CONFIG);
    expect(v.slots[0]).toMatchObject({ target: { id: 4436707, name: "OynxVale" }, targetStatus: "Abroad", targetOutIn: null });
    expect(v.slots[1].targetStatus).toBe("Jail");
  });

  it("the tag goes away when the target is Okay again", () => {
    let s = liveRoom();
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Hospital", outIn: 60 }] });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Okay" }] });
    const v = view(s, null, T0, CONFIG);
    expect(v.slots[0].flags).not.toContain("targetBusy");
    expect(s.hospUntil[4436707]).toBeUndefined();
  });

  it("a status change is broadcast (changed)", () => {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    const r = run(s, { type: "targets", targets: [{ id: 4436707, status: "Traveling" }] });
    expect(r.changed).toBe(true);
  });
});

// liveRoom: timer 3:00, so card i gets its turn in 120 + 240 * i seconds.
// v0.9.7: a card on a hospital target sits at the first place whose turn comes after the target is out.
// Ready cards fill the places in front of it; open slots fill the rest.
describe("hospital order: the card waits at its spot, open slots in front", () => {
  function hospClaim(outIn) {
    let s = liveRoom();
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Hospital", outIn }] });
    return apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
  }
  const shape = (s, now = T0) => flat(view(s, null, now, CONFIG).slots).map((c) => c.owner || "-");

  it("target out before the turn: the card keeps its place", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, ROELER);
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Hospital", outIn: 200 }] });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "join" }, T0, HASHUL);
    expect(owners(s)).toEqual(["RoelerNL", "KiwiGuy26", "Hashul"]);
  });

  it("still in hospital at the turn: open slots in front, ready players fill them", () => {
    let s = hospClaim(900); // out in 900 s: turn 4 (120 + 4 * 240 = 1080)
    expect(shape(s).slice(0, 5)).toEqual(["-", "-", "-", "-", "KiwiGuy26"]);
    const v = view(s, null, T0, CONFIG);
    expect(v.queued).toBe(1);
    expect(v.slots[0].flags).toContain("outsideNeeded");
    expect(flat(v.slots)[4]).toMatchObject({ owner: "KiwiGuy26", hospWait: true, targetOutIn: 900, eta: 1080 });
    s = apply(s, { type: "join" }, T0, ROELER);
    expect(shape(s).slice(0, 5)).toEqual(["RoelerNL", "-", "-", "-", "KiwiGuy26"]);
    s = apply(s, { type: "join" }, T0, HASHUL);
    s = apply(s, { type: "join" }, T0, WATCHER);
    s = apply(s, { type: "join" }, T0, BOSS);
    expect(owners(s)).toEqual(["RoelerNL", "Hashul", "Watch", "Boss", "KiwiGuy26"]);
    s = apply(s, { type: "join" }, T0, ROELER);
    expect(owners(s)).toEqual(["RoelerNL", "Hashul", "Watch", "Boss", "KiwiGuy26", "RoelerNL"]);
  });

  it("cards on hospital targets are ordered by when the target gets out", () => {
    let s = liveRoom();
    s = apply(s, {
      type: "targets",
      targets: [{ id: 4436707, status: "Hospital", outIn: 2000 }, { id: 4299724, status: "Hospital", outIn: 1000 }],
    });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale"), call("c2", "Hashul", 4299724, "Sk8trix")] });
    s = apply(s, { type: "join" }, T0, ROELER);
    expect(owners(s)).toEqual(["RoelerNL", "Hashul", "KiwiGuy26"]);
  });

  it("two cards with the same hospital time keep first come, first served", () => {
    let s = liveRoom();
    s = apply(s, {
      type: "targets",
      targets: [{ id: 4436707, status: "Hospital", outIn: 2000 }, { id: 4299724, status: "Hospital", outIn: 2000 }],
    });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale"), call("c2", "Hashul", 4299724, "Sk8trix")] });
    s = apply(s, { type: "join" }, T0, ROELER);
    expect(owners(s)).toEqual(["RoelerNL", "KiwiGuy26", "Hashul"]);
  });

  it("works when the call comes before the hospital time is known", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, ROELER);
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Hospital", outIn: 900 }] }, T0 + 500);
    s = apply(s, { type: "join" }, T0 + 500, HASHUL);
    expect(owners(s)).toEqual(["RoelerNL", "Hashul", "KiwiGuy26"]);
  });

  it("target out of hospital: the card stops waiting", () => {
    let s = hospClaim(900);
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Okay" }] });
    s = apply(s, { type: "join" }, T0, ROELER);
    expect(shape(s).slice(0, 2)).toEqual(["KiwiGuy26", "RoelerNL"]);
  });

  it("a card moved by hand stays where it was put and moves up with the queue", () => {
    let s = hospClaim(900);
    s = apply(s, { type: "join" }, T0, ROELER);
    s = apply(s, { type: "admin", action: "reorder", slotId: s.slots.find((x) => x.owner === "KiwiGuy26").id, toIndex: 0 }, T0, BOSS);
    s = apply(s, { type: "join" }, T0, HASHUL);
    expect(shape(s).slice(0, 3)).toEqual(["KiwiGuy26", "RoelerNL", "Hashul"]);
  });

  it("hospital with no countdown on the page: tag, no wait", () => {
    let s = liveRoom();
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Hospital" }] });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "join" }, T0, ROELER);
    expect(owners(s)).toEqual(["KiwiGuy26", "RoelerNL"]);
    expect(view(s, null, T0, CONFIG).slots[0].flags).toContain("targetBusy");
  });

  it("no chain running: no open slots, first come first served", () => {
    let s = apply(warRoom(), { type: "targets", targets: [{ id: 4436707, status: "Hospital", outIn: 900 }] });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "join" }, T0, ROELER);
    expect(shape(s).slice(0, 2)).toEqual(["KiwiGuy26", "RoelerNL"]);
  });

  it("a hit on an open slot does not use the waiting card", () => {
    let s = hospClaim(900);
    s = apply(s, { type: "hit", n: 218, hitter: "Sk8trix" }, T0 + 10000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 10000);
    s = apply(s, { type: "tick" }, T0 + 40000);
    expect(owners(s)).toEqual(["KiwiGuy26"]);
  });
});

describe("v0.9.7: every CAT call has a card", () => {
  it("a call card removed with the call still up comes back at the back", () => {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "join" }, T0, ROELER);
    const kiwi = s.slots.find((x) => x.owner === "KiwiGuy26").id;
    s = apply(s, { type: "admin", action: "remove", slotId: kiwi }, T0, BOSS);
    expect(owners(s)).toEqual(["RoelerNL", "KiwiGuy26"]);
  });

  it("after Clear queue, the calls on the page come back", () => {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale"), call("c2", "Hashul", 4299724, "Sk8trix")] });
    s = apply(s, { type: "admin", action: "clear" }, T0, BOSS);
    expect(owners(s)).toEqual([]);
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale"), call("c2", "Hashul", 4299724, "Sk8trix")] });
    expect(owners(s)).toEqual(["KiwiGuy26", "Hashul"]);
  });

  it("a card that left with a hit stays gone until CAT shows a new call, then goes to the back", () => {
    let s = liveRoom();
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "join" }, T0, ROELER);
    s = apply(s, { type: "hit", n: 218, hitter: "KiwiGuy26", target: "OynxVale" }, T0 + 10000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 10000);
    expect(owners(s)).toEqual(["RoelerNL"]);
    // CAT has not dropped the old call yet: still no card.
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale"), call("c9", "Hashul", 4299724, "Sk8trix")] }, T0 + 11000);
    expect(owners(s)).toEqual(["RoelerNL", "Hashul"]);
    // New call: a new card at the back.
    s = apply(s, { type: "calls", calls: [call("c9", "Hashul", 4299724, "Sk8trix"), call("c2", "KiwiGuy26", 4436707, "OynxVale")] }, T0 + 12000);
    expect(owners(s)).toEqual(["RoelerNL", "Hashul", "KiwiGuy26"]);
    expect(s.usedCalls).toEqual([]);
  });

  it("calls only make cards during a war", () => {
    let s = apply(initialState(), { type: "chain", count: 40, timer: 200 });
    s.calls = { c1: { caller: "KiwiGuy26", targetId: 4436707, targetName: "OynxVale" } };
    s = apply(s, { type: "tick" });
    expect(s.slots).toEqual([]);
  });
});

describe("v0.9.7: kill feed hits remove the hitter's card", () => {
  it("the hitter's card on another target stays", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "calls", calls: [call("c1", "RoelerNL", 4436707, "OynxVale")] });
    s = apply(s, { type: "hit", n: 218, hitter: "RoelerNL", target: "Sk8trix" }, T0 + 10000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 10000);
    expect(owners(s)).toEqual(["KiwiGuy26", "RoelerNL"]);
  });

  it("the hitter's card on the target they hit leaves", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "calls", calls: [call("c1", "RoelerNL", 4436707, "OynxVale")] });
    s = apply(s, { type: "hit", n: 218, hitter: "RoelerNL", target: "OynxVale" }, T0 + 10000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 10000);
    expect(owners(s)).toEqual(["KiwiGuy26"]);
    expect(s.usedCalls.map((u) => u.id)).toEqual(["c1"]);
  });
});

describe("v0.9.7: Outside hit needed card", () => {
  it("Full control or a Chain watcher puts it at #1, in front of everyone", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "admin", action: "outsideNeeded" }, T0, WATCHER);
    const v = view(s, null, T0, CONFIG);
    expect(v.slots[0]).toMatchObject({ owner: null, outsideCard: true });
    expect(v.slots[0].id).toBeTruthy();
    expect(v.slots[0].flags).toContain("outsideNeeded");
    expect(v.slots[1].owner).toBe("KiwiGuy26");
    expect(v.queued).toBe(2);
  });

  it("members cannot add it", () => {
    const r = run(liveRoom(), { type: "admin", action: "outsideNeeded" }, T0, KIWI);
    expect(r.error).toBe("forbidden");
  });

  it("any hit takes it", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "admin", action: "outsideNeeded" }, T0, BOSS);
    s = apply(s, { type: "hit", n: 218, hitter: "Sk8trix" }, T0 + 10000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 10000);
    const v = view(s, null, T0 + 10000, CONFIG);
    expect(v.slots[0].owner).toBe("KiwiGuy26");
    expect(v.slots.some((c) => c.outsideCard)).toBe(false);
  });

  it("can be removed like any card", () => {
    let s = apply(liveRoom(), { type: "admin", action: "outsideNeeded" }, T0, BOSS);
    s = apply(s, { type: "admin", action: "remove", slotId: s.slots[0].id }, T0, BOSS);
    expect(s.slots).toEqual([]);
  });
});

describe("outside hit needed", () => {
  it("shows on the first card when nobody is queued", () => {
    const v = view(liveRoom(), null, T0, CONFIG);
    // Five open slots in a row: one card (v0.9.8), flagged like its first place.
    expect(v.slots).toHaveLength(1);
    expect(v.slots[0]).toMatchObject({ n: 218, nEnd: 222, count: 5 });
    expect(v.slots[0].flags).toEqual(["empty", "outsideNeeded"]);
  });

  it("anyone taking it with + becomes first", () => {
    let s = apply(liveRoom(), { type: "join" }, T0, ROELER);
    const v = view(s, null, T0, CONFIG);
    expect(v.slots[0].owner).toBe("RoelerNL");
    expect(v.slots[0].flags).not.toContain("outsideNeeded");
  });
});

describe("slot display math (handoff table)", () => {
  const table = [
    [0, 5],
    [3, 5],
    [5, 7],
    [6, 8],
    [7, 9],
    [8, 10],
    [9, 10],
    [10, 10],
    [14, 14],
  ];
  for (const [q, shown] of table) {
    it(`${q} queued shows ${shown} cards`, () => {
      expect(cardsToShow(q, CONFIG)).toBe(shown);
      let s = liveRoom();
      for (let i = 0; i < q; i++) s = apply(s, { type: "join" }, T0, { name: "P" + i, role: "member" });
      const v = view(s, null, T0, CONFIG);
      expect(flat(v.slots)).toHaveLength(shown);
      expect(v.full).toBe(q >= 10);
    });
  }

  it("shows time estimates under 10, none from 10", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    let v = view(s, null, T0, CONFIG);
    // Timer 3:00: first slot in 120 s, next one 240 s later.
    expect(v.slots[0].eta).toBe(120);
    expect(v.slots[1].eta).toBe(360);
    for (let i = 0; i < 10; i++) s = apply(s, { type: "join" }, T0, { name: "P" + i, role: "member" });
    v = view(s, null, T0, CONFIG);
    expect(v.slots[0].eta).toBeUndefined();
  });

  it("numbers slots from the next chain hit", () => {
    const v = view(liveRoom(), null, T0, CONFIG);
    expect(flat(v.slots).map((c) => c.n)).toEqual([218, 219, 220, 221, 222]);
  });
});

describe("alert phases", () => {
  it("none above 1:10, getReady at 1:10, atRisk at 0:30", () => {
    const chain = { count: 217, timer: 180, at: T0 };
    expect(alertFor(chain, T0, CONFIG)).toBeNull();
    expect(alertFor(chain, T0 + 110000, CONFIG)).toBe("getReady");
    expect(alertFor(chain, T0 + 150000, CONFIG)).toBe("atRisk");
    expect(alertFor({ ...chain, count: 0 }, T0 + 150000, CONFIG)).toBeNull();
  });

  it("the room wakes up at 1:10 and 0:30 to push the alert", () => {
    const s = liveRoom();
    expect(nextDeadline(s, T0, CONFIG)).toBe(T0 + 110000);
    expect(nextDeadline(s, T0 + 110000, CONFIG)).toBe(T0 + 150000);
    const r = run(s, { type: "tick" }, T0 + 110000);
    expect(r.changed).toBe(true);
    expect(r.state.alert).toBe("getReady");
  });

  it("timer extrapolates from the last report", () => {
    expect(timerNow({ timer: 180, at: T0 }, T0 + 30000)).toBe(150);
    expect(timerNow({ timer: 10, at: T0 }, T0 + 30000)).toBe(0);
  });
});

describe("permissions", () => {
  function three() {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "join" }, T0, HASHUL);
    return apply(s, { type: "join" }, T0, ROELER);
  }

  it("members cannot use admin actions", () => {
    const s = three();
    expect(run(s, { type: "admin", action: "remove", slotId: s.slots[0].id }, T0, KIWI).error).toBe("forbidden");
  });

  it("leader can reorder, add, remove and set any target", () => {
    let s = three();
    s = apply(s, { type: "admin", action: "reorder", slotId: s.slots[2].id, toIndex: 0 }, T0, BOSS);
    expect(owners(s)).toEqual(["RoelerNL", "KiwiGuy26", "Hashul"]);
    s = apply(s, { type: "admin", action: "add", owner: "Newbie", target: { id: 7, name: "Foe" } }, T0, BOSS);
    expect(owners(s)).toEqual(["RoelerNL", "KiwiGuy26", "Hashul", "Newbie"]);
    s = apply(s, { type: "admin", action: "remove", slotId: s.slots[1].id }, T0, BOSS);
    expect(owners(s)).toEqual(["RoelerNL", "Hashul", "Newbie"]);
    s = apply(s, { type: "admin", action: "setTarget", slotId: s.slots[0].id, target: { id: 8, name: "Foe2" } }, T0, BOSS);
    expect(s.slots[0].target).toEqual({ id: 8, name: "Foe2" });
  });

  it("Chain watchers have the same queue powers", () => {
    let s = three();
    s = apply(s, { type: "admin", action: "reorder", slotId: s.slots[1].id, toIndex: 2 }, T0, WATCHER);
    expect(owners(s)).toEqual(["KiwiGuy26", "RoelerNL", "Hashul"]);
  });

  it("roles come from position and grants (Chain watchers by name only)", () => {
    const grants = { positions: ["Chain command"], names: ["Hashul"] };
    expect(roleFor({ name: "A", position: "Leader" }, grants, CONFIG)).toBe("leader");
    expect(roleFor({ name: "A", position: "Co-leader" }, grants, CONFIG)).toBe("leader");
    expect(roleFor({ name: "A", position: "Chain command" }, grants, CONFIG)).toBe("member");
    expect(roleFor({ name: "Hashul", position: "Member" }, grants, CONFIG)).toBe("watcher");
    expect(roleFor({ name: "B", position: "Member" }, grants, CONFIG)).toBe("member");
  });

  it("clear wipes the war data", () => {
    let s = three();
    s = apply(s, { type: "admin", action: "clear" }, T0, BOSS);
    expect(s.slots).toHaveLength(0);
    expect(s.chain.count).toBeNull();
  });
});

describe("delete after the war", () => {
  it("wipes queue and hits after 12 hours with no reports", () => {
    let s = liveRoom();
    s = apply(s, { type: "join" }, T0, KIWI);
    s = apply(s, { type: "hit", n: 218, hitter: "KiwiGuy26" }, T0);
    s = apply(s, { type: "tick" }, T0 + 12 * 3600 * 1000);
    expect(s.slots).toHaveLength(0);
    expect(s.hits).toHaveLength(0);
  });
});

describe("broadcast only on real changes", () => {
  it("a repeated report changes nothing", () => {
    const s = liveRoom();
    const r = run(s, { type: "chain", count: 217, timer: 179 }, T0 + 1000);
    expect(r.changed).toBe(false);
    expect(r.state.version).toBe(s.version);
  });

  it("a timer drift over 2 s is pushed", () => {
    const s = liveRoom();
    const r = run(s, { type: "chain", count: 217, timer: 170 }, T0 + 1000);
    expect(r.changed).toBe(true);
  });

  it("unknown message types are refused", () => {
    expect(run(liveRoom(), { type: "eval", code: "x" }).error).toBe("bad_type");
  });
});

describe("view", () => {
  it("tells each member their role", () => {
    const v = view(liveRoom(), BOSS, T0, CONFIG);
    expect(v.you).toEqual({ name: "Boss", role: "leader" });
    expect(v.configVersion).toBe(CONFIG.version);
  });
});
