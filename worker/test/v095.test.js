import { describe, it, expect } from "vitest";
import { CONFIG } from "../src/config.js";
import { initialState, reduce, view } from "../src/rules.js";

// v0.9.5: Full control can force War or Chain mode. It stays until someone picks Auto.

const T0 = 1_000_000_000;
const MIN = 60 * 1000;
const BOSS = { name: "Boss", role: "leader" };
const WATCH = { name: "Eye", role: "watcher" };
const KIWI = { name: "KiwiGuy26", role: "member" };
const go = (state, ev, player = BOSS, now = T0) => reduce(state, ev, { now, player, config: CONFIG });
const mode = (force) => ({ type: "mode", force });
const warOn = { type: "war", on: true, sig: 2 };
const warOff = { type: "war", on: false, sig: 2 };

describe("forced mode", () => {
  it("starts on Auto", () => {
    const s = initialState();
    expect(view(s, BOSS, T0, CONFIG).forced).toBe(null);
    expect(view(s, BOSS, T0, CONFIG).mode).toBe("chain");
  });

  it("only Full control can change it", () => {
    const s = initialState();
    expect(go(s, mode("war"), WATCH).error).toBe("forbidden");
    expect(go(s, mode("war"), KIWI).error).toBe("forbidden");
    expect(go(s, mode("war")).error).toBe(null);
  });

  it("refuses an unknown mode", () => {
    expect(go(initialState(), mode("push")).error).toBe("bad_mode");
    expect(go(initialState(), { type: "mode" }).error).toBe("bad_mode");
  });

  it("War: switches right away, everyone sees it", () => {
    const r = go(initialState(), mode("war"));
    expect(r.changed).toBe(true);
    expect(view(r.state, KIWI, T0, CONFIG).mode).toBe("war");
    expect(view(r.state, KIWI, T0, CONFIG).forced).toBe("war");
    expect(view(r.state, KIWI, T0, CONFIG).seen.forced).toBe("war");
  });

  it("War: a page saying no war cannot end it, even after 10 min", () => {
    let s = go(initialState(), mode("war")).state;
    s = go(s, warOff, KIWI, T0 + 60 * MIN).state;
    expect(s.mode).toBe("war");
  });

  it("Chain: ends the war the normal way (enemy targets become Outside)", () => {
    let s = go(initialState(), warOn, KIWI).state;
    s = go(s, { type: "admin", action: "add", owner: "A", target: { id: 7, name: "Enemy" } }).state;
    s = go(s, mode("chain")).state;
    expect(s.mode).toBe("chain");
    expect(s.slots[0].target).toBe("outside");
  });

  it("Chain: a page saying war is on cannot start one", () => {
    let s = go(initialState(), mode("chain")).state;
    s = go(s, warOn, KIWI, T0 + MIN).state;
    expect(s.mode).toBe("chain");
  });

  it("stays through Clear queue", () => {
    let s = go(initialState(), mode("war")).state;
    s = go(s, { type: "admin", action: "clear" }).state;
    expect(s.forceMode).toBe("war");
    expect(s.mode).toBe("war");
  });

  it("stays through the 12 h wipe", () => {
    let s = go(initialState(), mode("war")).state;
    s = go(s, { type: "join" }, KIWI).state;
    s = go(s, { type: "tick" }, BOSS, T0 + 13 * 60 * MIN).state;
    expect(s.slots.length).toBe(0);
    expect(s.forceMode).toBe("war");
    expect(s.mode).toBe("war");
  });

  it("Auto: detection takes over again", () => {
    let s = go(initialState(), mode("war")).state;
    s = go(s, mode("auto"), BOSS, T0 + MIN).state;
    expect(view(s, BOSS, T0 + MIN, CONFIG).forced).toBe(null);
    expect(s.mode).toBe("war");
    // No war on the pages: back to chain once the usual 10 min pass.
    s = go(s, warOff, KIWI, T0 + 5 * MIN).state;
    expect(s.mode).toBe("war");
    s = go(s, warOff, KIWI, T0 + 12 * MIN).state;
    expect(s.mode).toBe("chain");
  });

  it("Auto from Chain: a page saying war is on switches to War", () => {
    let s = go(initialState(), mode("chain")).state;
    s = go(s, mode("auto")).state;
    s = go(s, warOn, KIWI).state;
    expect(s.mode).toBe("war");
  });
});
