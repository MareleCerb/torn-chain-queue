import { describe, it, expect } from "vitest";
import { CONFIG } from "../src/config.js";
import { initialState, reduce, view } from "../src/rules.js";

const T0 = 1_000_000_000;
const KIWI = { name: "KiwiGuy26", role: "member" };
const HASHUL = { name: "Hashul", role: "member" };
const ROELER = { name: "RoelerNL", role: "member" };
const BOSS = { name: "Boss", role: "leader" };
const WATCHER = { name: "Watch", role: "watcher" };

function run(state, ev, now = T0, player = KIWI) {
  return reduce(state, ev, { now, player, config: CONFIG });
}
function apply(state, ev, now = T0, player = KIWI) {
  const r = run(state, ev, now, player);
  if (r.error) throw new Error("unexpected error " + r.error);
  return r.state;
}
const call = (callId, caller, targetId, targetName) => ({ callId, caller, targetId, targetName });
const room = (style) => apply({ ...initialState(), mode: "war", warSeenAt: T0, warStyle: style }, { type: "chain", count: 217, timer: 180 });
const owners = (s, now = T0) => view(s, null, now, CONFIG).slots.filter((c) => c.owner).map((c) => c.owner);

describe("v0.9.8: every CAT call keeps a card (desync fix)", () => {
  it("a card used for an Outside hit comes back: CAT still shows the call", () => {
    let s = room("hold");
    // Fladder called BiggyJMan (traveling), then took the turn with an Outside hit.
    const calls = [call("c1", "Fladder", 111, "BiggyJMan")];
    s = apply(s, { type: "calls", calls });
    s = apply(s, { type: "targets", targets: [{ id: 111, status: "Traveling" }] });
    s = apply(s, { type: "hit", n: 218, hitter: "Fladder", target: "SomeOutsider" }, T0 + 5000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 5000);
    // The call is still in CAT: the card is still in the queue.
    expect(owners(s, T0 + 5000)).toEqual(["Fladder"]);
    s = apply(s, { type: "calls", calls }, T0 + 6000);
    expect(owners(s, T0 + 6000)).toEqual(["Fladder"]);
  });

  it("a hit on the called target: no card while CAT drops the call", () => {
    let s = room("hold");
    const calls = [call("c1", "Fladder", 111, "BiggyJMan")];
    s = apply(s, { type: "calls", calls });
    s = apply(s, { type: "hit", n: 218, hitter: "Fladder", target: "BiggyJMan" }, T0 + 5000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 5000);
    s = apply(s, { type: "calls", calls }, T0 + 10000);
    expect(owners(s, T0 + 10000)).toEqual([]);
  });

  it("CAT still shows that call after usedCallMs: new card at the back", () => {
    let s = room("hold");
    s = apply(s, { type: "join" }, T0, HASHUL);
    const calls = [call("c1", "Fladder", 111, "BiggyJMan")];
    s = apply(s, { type: "calls", calls });
    s = apply(s, { type: "hit", n: 218, hitter: "Hashul" }, T0 + 5000);
    s = apply(s, { type: "chain", count: 218, timer: 300 }, T0 + 5000);
    // Unknown target: Fladder's card stays (Hashul hit, not Fladder).
    expect(owners(s, T0 + 5000)).toEqual(["Fladder"]);
    s = apply(s, { type: "hit", n: 219, hitter: "Fladder", target: "BiggyJMan" }, T0 + 10000);
    s = apply(s, { type: "chain", count: 219, timer: 300 }, T0 + 10000);
    expect(owners(s, T0 + 10000)).toEqual([]);
    s = apply(s, { type: "tick" }, T0 + 10000 + CONFIG.timings.usedCallMs + 1000);
    expect(s.slots.map((x) => x.owner)).toEqual(["Fladder"]);
  });

  it("old saved usedCalls (plain ids) are dropped, so the call gets its card back", () => {
    let s = room("hold");
    s.calls = { c1: { caller: "Fladder", targetId: 111, targetName: "BiggyJMan" } };
    s.usedCalls = ["c1"];
    s = apply(s, { type: "tick" }, T0 + 1000);
    expect(s.slots.map((x) => x.owner)).toEqual(["Fladder"]);
  });
});

describe("v0.9.8: Push and Hold", () => {
  it("a war starts in Push", () => {
    let s = apply(initialState(), { type: "war", on: true, sig: 2 });
    expect(s.mode).toBe("war");
    expect(s.warStyle).toBe("push");
    s = apply(s, { type: "style", style: "hold" }, T0, WATCHER);
    expect(s.warStyle).toBe("hold");
    expect(view(s, null, T0, CONFIG).style).toBe("hold");
  });

  it("Full control and Chain watchers switch it, members cannot", () => {
    const s = room("push");
    expect(run(s, { type: "style", style: "hold" }, T0, KIWI).error).toBe("forbidden");
    expect(apply(s, { type: "style", style: "hold" }, T0, BOSS).warStyle).toBe("hold");
    expect(apply(s, { type: "style", style: "hold" }, T0, WATCHER).warStyle).toBe("hold");
    expect(run(s, { type: "style", style: "nope" }, T0, BOSS).error).toBe("bad_style");
  });

  it("Peace has no style", () => {
    const s = apply(initialState(), { type: "chain", count: 5, timer: 200 });
    expect(view(s, null, T0, CONFIG).style).toBeNull();
  });

  it("Clear keeps the style", () => {
    let s = room("hold");
    s = apply(s, { type: "admin", action: "clear" }, T0, BOSS);
    expect(s.warStyle).toBe("hold");
  });

  it("Push: ready cards hit ASAP, hospital cards when the target is out", () => {
    let s = room("push");
    s = apply(s, { type: "targets", targets: [{ id: 1, status: "Hospital", outIn: 200 }, { id: 2, status: "Okay" }] });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 1, "Alpha_J")] });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 1, "Alpha_J"), call("c2", "Hashul", 2, "Sndp")] });
    s = apply(s, { type: "join" }, T0, ROELER);
    const v = view(s, null, T0, CONFIG);
    const cards = v.slots.filter((c) => c.owner);
    expect(cards.map((c) => [c.owner, c.eta])).toEqual([
      ["Hashul", 0],
      ["RoelerNL", 0],
      ["KiwiGuy26", 200],
    ]);
  });

  it("Push: a long hospital wait shows the gap as open slots, one Outside hit per 4 min", () => {
    let s = room("push"); // timer 3:00
    s = apply(s, { type: "targets", targets: [{ id: 1, status: "Hospital", outIn: 4 * 3600 }] });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 1, "Alpha_J")] });
    const v = view(s, null, T0, CONFIG);
    // First Outside hit at 1:00 (120 s), then every 240 s until the target is out.
    expect(v.slots[0]).toMatchObject({ n: 218, eta: 120, id: null });
    expect(v.slots[0].count).toBeGreaterThanOrEqual(3);
    const gap = v.slots[0].count;
    expect(120 + (gap - 1) * 240 + 300 - 30).toBeGreaterThanOrEqual(4 * 3600);
    expect(v.slots[1]).toMatchObject({ owner: "KiwiGuy26", eta: 4 * 3600, n: 218 + gap });
    expect(v.slots).toHaveLength(2);
  });

  it("Hold keeps the 1:00 order", () => {
    let s = room("hold");
    s = apply(s, { type: "join" }, T0, ROELER);
    s = apply(s, { type: "join" }, T0, HASHUL);
    const v = view(s, null, T0, CONFIG);
    expect(v.slots.slice(0, 2).map((c) => c.eta)).toEqual([120, 360]);
  });
});

describe("v0.9.8: open slots grouped", () => {
  it("two open slots stay as two cards, three or more become one", () => {
    let s = room("hold");
    s = apply(s, { type: "join" }, T0, ROELER);
    s = apply(s, { type: "join" }, T0, HASHUL);
    s = apply(s, { type: "join" }, T0, KIWI);
    // 3 queued: 5 shown, 2 open at the end.
    let v = view(s, null, T0, CONFIG);
    expect(v.slots.map((c) => c.count || 1)).toEqual([1, 1, 1, 1, 1]);
    s = room("hold");
    s = apply(s, { type: "join" }, T0, ROELER);
    v = view(s, null, T0, CONFIG);
    expect(v.slots).toHaveLength(2);
    expect(v.slots[1]).toMatchObject({ n: 219, nEnd: 222, count: 4, k: 1, eta: 360 });
  });
});
