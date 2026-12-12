import { describe, it, expect } from "vitest";
import { CONFIG } from "../src/config.js";
import { initialState, reduce, view, nextBonusHit } from "../src/rules.js";

// v0.8.0: chain mode (no war) and the war signal.

const T0 = 1_000_000_000;
const KIWI = { name: "KiwiGuy26", role: "member" };
const HASHUL = { name: "Hashul", role: "member" };
const WATCHER = { name: "Watch", role: "watcher" };
const OFF_MS = CONFIG.timings.warOffSeconds * 1000;

function apply(state, ev, now = T0, player = KIWI) {
  const r = reduce(state, ev, { now, player, config: CONFIG });
  if (r.error) throw new Error("unexpected error " + r.error);
  return r.state;
}

const call = (callId, caller, targetId, targetName) => ({ callId, caller, targetId, targetName });

describe("mode: chain by default, war when a page shows a war", () => {
  it("a new room is in chain mode", () => {
    const s = initialState();
    expect(s.mode).toBe("chain");
    expect(view(s, null, T0, CONFIG).mode).toBe("chain");
  });

  it("war on: war mode right away, for everyone", () => {
    const r = reduce(initialState(), { type: "war", on: true, sig: 2 }, { now: T0, player: KIWI, config: CONFIG });
    expect(r.changed).toBe(true);
    expect(r.state.mode).toBe("war");
    expect(view(r.state, null, T0, CONFIG).seen.mode).toBe("war");
  });

  it("rejects a malformed war report", () => {
    const r = reduce(initialState(), { type: "war", on: "yes" }, { now: T0, player: KIWI, config: CONFIG });
    expect(r.error).toBe("bad_war");
  });

  it("war off is ignored while someone said war is on recently", () => {
    let s = apply(initialState(), { type: "war", on: true, sig: 2 });
    s = apply(s, { type: "war", on: false }, T0 + OFF_MS - 1000);
    expect(s.mode).toBe("war");
  });

  it("war off after warOffSeconds of silence: back to chain mode", () => {
    let s = apply(initialState(), { type: "war", on: true, sig: 2 });
    s = apply(s, { type: "war", on: false }, T0 + OFF_MS);
    expect(s.mode).toBe("chain");
  });

  it("a war refresh keeps war mode alive", () => {
    let s = apply(initialState(), { type: "war", on: true, sig: 2 });
    s = apply(s, { type: "war", on: true, sig: 2 }, T0 + OFF_MS - 1000);
    s = apply(s, { type: "war", on: false }, T0 + OFF_MS + 1000);
    expect(s.mode).toBe("war");
    expect(view(s, null, T0 + OFF_MS + 1000, CONFIG).seen.warAgo).toBe(2);
  });
});

describe("war starts while a chain queue exists", () => {
  it("the queue stays as is, CAT calls add behind it", () => {
    let s = apply(initialState(), { type: "chain", count: 40, timer: 200 });
    s = apply(s, { type: "join" }, T0, HASHUL);
    s = apply(s, { type: "war", on: true, sig: 2 });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    const v = view(s, null, T0, CONFIG);
    expect(v.slots.filter((c) => c.owner).map((c) => c.owner)).toEqual(["Hashul", "KiwiGuy26"]);
    expect(v.slots[0].target).toBe("outside");
  });
});

describe("war ends", () => {
  function warQueue() {
    let s = apply(initialState(), { type: "war", on: true, sig: 2 });
    s = apply(s, { type: "chain", count: 247, timer: 200, nextBonus: 250, claimer: "Hashul" });
    s = apply(s, { type: "targets", targets: [{ id: 4436707, status: "Hospital", name: "OynxVale", outIn: 900 }] });
    s = apply(s, { type: "calls", calls: [call("c1", "KiwiGuy26", 4436707, "OynxVale")] });
    s = apply(s, { type: "join" }, T0, WATCHER);
    return s;
  }

  it("cards keep their order, enemy targets become Outside, war facts are dropped", () => {
    let s = warQueue();
    s = apply(s, { type: "war", on: false }, T0 + OFF_MS);
    expect(s.mode).toBe("chain");
    const v = view(s, WATCHER, T0 + OFF_MS, CONFIG);
    const cards = v.slots.filter((c) => c.owner);
    // The chain timer ran out before the war ended: no hospital wait, first come first served.
    // Hashul sat on bonus #250.
    expect(cards.map((c) => c.owner)).toEqual(["KiwiGuy26", "Watch", "Hashul"]);
    expect(cards.map((c) => c.n)).toEqual([248, 249, 250]);
    expect(cards.every((c) => c.target === "outside")).toBe(true);
    expect(cards.some((c) => c.flags.includes("targetBusy"))).toBe(false);
    expect(v.enemies).toBeUndefined();
    expect(s.calls).toEqual({});
    expect(s.targets).toEqual({});
  });
});

describe("chain mode bonus numbers", () => {
  it("next bonus comes from the bonus list", () => {
    expect(nextBonusHit(0, CONFIG)).toBe(10);
    expect(nextBonusHit(10, CONFIG)).toBe(25);
    expect(nextBonusHit(412, CONFIG)).toBe(500);
  });

  it("whoever's card lands on a bonus number gets the bonus style", () => {
    let s = apply(initialState(), { type: "chain", count: 498, timer: 200 });
    s = apply(s, { type: "join" }, T0, HASHUL);
    s = apply(s, { type: "join" }, T0, KIWI);
    const v = view(s, null, T0, CONFIG);
    expect(v.chain.nextBonus).toBe(500);
    expect(v.chain.claimer).toBe(null);
    expect(v.slots[0].flags).not.toContain("bonus");
    expect(v.slots[1].n).toBe(500);
    expect(v.slots[1].owner).toBe("KiwiGuy26");
    expect(v.slots[1].flags).toContain("bonus");
  });

  it("no claim pin in chain mode: the bonus card is not pinned", () => {
    let s = apply(initialState(), { type: "chain", count: 499, timer: 200 });
    s = apply(s, { type: "join" }, T0, HASHUL);
    const v = view(s, null, T0, CONFIG);
    expect(v.slots[0].pinned).toBe(false);
  });
});

describe("chain mode page warning", () => {
  it("only the chain view parts of chain mode count", () => {
    let s = initialState();
    s = apply(s, { type: "health", view: "chain", missing: ["attacks", "bonus"] });
    expect(Object.keys(s.health)).toEqual(["attacks"]);
  });

  it("a player list report in chain mode is ignored quietly", () => {
    let s = initialState();
    const r = reduce(s, { type: "health", view: "rank", missing: ["calls"] }, { now: T0, player: KIWI, config: CONFIG });
    expect(r.error).toBe(null);
    expect(r.state.health).toEqual({});
  });

  it("switching to chain mode clears war warnings", () => {
    let s = apply(initialState(), { type: "war", on: true, sig: 2 });
    s = apply(s, { type: "health", view: "rank", missing: ["calls"] });
    s = apply(s, { type: "war", on: false }, T0 + OFF_MS);
    expect(s.health).toEqual({});
  });
});

describe("clear keeps the mode", () => {
  it("Clear queue during a war stays in war mode", () => {
    let s = apply(initialState(), { type: "war", on: true, sig: 2 });
    s = apply(s, { type: "join" });
    s = apply(s, { type: "admin", action: "clear" }, T0, WATCHER);
    expect(s.mode).toBe("war");
    expect(s.slots).toHaveLength(0);
  });
});
