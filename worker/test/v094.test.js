import { describe, it, expect } from "vitest";
import { CONFIG } from "../src/config.js";
import { initialState, reduce, view } from "../src/rules.js";

// v0.9.4: lastMove says which card was moved by hand, so scripts can make it glow.

const T0 = 1_000_000_000;
const BOSS = { name: "Boss", role: "leader" };
const KIWI = { name: "KiwiGuy26", role: "member" };
const go = (state, ev, player = BOSS) => reduce(state, ev, { now: T0, player, config: CONFIG });
const move = (slotId, toIndex) => ({ type: "admin", action: "reorder", slotId, toIndex });

function three() {
  let s = initialState();
  for (const name of ["A", "B", "C"]) s = go(s, { type: "join" }, { name, role: "member" }).state;
  return s;
}

describe("lastMove", () => {
  it("is empty until a card is moved by hand", () => {
    const s = three();
    expect(view(s, KIWI, T0, CONFIG).lastMove).toBe(null);
  });
  it("says which card moved, and counts up", () => {
    let s = three();
    const [a, , c] = s.slots.map((x) => x.id);
    let r = go(s, move(c, 0));
    expect(r.changed).toBe(true);
    expect(view(r.state, KIWI, T0, CONFIG).lastMove).toEqual({ id: c, n: 1 });
    r = go(r.state, move(a, 2));
    expect(view(r.state, KIWI, T0, CONFIG).lastMove).toEqual({ id: a, n: 2 });
  });
  it("does not change on a refused reorder", () => {
    const s = three();
    expect(go(s, move(s.slots[0].id, 1), KIWI).state.lastMove).toBe(null);
    expect(go(s, move("nope", 1)).state.lastMove).toBe(null);
  });
  it("does not change on a join, an add, a target, a removal, a hit or a clear", () => {
    let s = go(three(), move("s1", 2)).state;
    const before = s.lastMove;
    for (const ev of [
      { type: "join" },
      { type: "admin", action: "add", owner: "Zed" },
      { type: "admin", action: "setTarget", slotId: s.slots[0].id, target: "outside" },
      { type: "admin", action: "remove", slotId: s.slots[0].id },
      { type: "chain", count: 20, timer: 200 },
      { type: "chain", count: 21, timer: 300 },
      { type: "admin", action: "clear" },
    ]) {
      const r = go(s, ev);
      expect(r.error).toBe(null);
      s = r.state;
      expect(s.lastMove).toEqual(before);
    }
  });
  it("works on a queue saved by an older version", () => {
    const s = three();
    delete s.lastMove;
    expect(view(s, KIWI, T0, CONFIG).lastMove).toBe(null);
    expect(go(s, move(s.slots[0].id, 1)).state.lastMove.n).toBe(1);
  });
});
