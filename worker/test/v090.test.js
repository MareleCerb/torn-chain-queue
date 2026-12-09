import { describe, it, expect } from "vitest";
import { CONFIG } from "../src/config.js";
import { initialState, reduce, view, alertFor, cleanClaimer } from "../src/rules.js";

// v0.9.0: war signal from Torn's war box, CAT words in the bonus row, chain death standby.

const T0 = 1_000_000_000;
const KIWI = { name: "KiwiGuy26", role: "member" };

function apply(state, ev, now = T0, player = KIWI) {
  const r = reduce(state, ev, { now, player, config: CONFIG });
  if (r.error) throw new Error("unexpected error " + r.error);
  return r.state;
}

describe("war signal", () => {
  it("a 'war on' from a script before v0.9.0 (no sig) is ignored", () => {
    const s = apply(initialState(), { type: "war", on: true });
    expect(s.mode).toBe("chain");
  });
  it("a 'war on' with sig 2 starts war mode", () => {
    const s = apply(initialState(), { type: "war", on: true, sig: 2 });
    expect(s.mode).toBe("war");
  });
  it("the war status bar is no longer a page part to check", () => {
    let s = apply(initialState(), { type: "war", on: true, sig: 2 });
    s = apply(s, { type: "health", view: "rank", missing: ["warBar"] });
    expect(s.health).toEqual({});
  });
});

describe("bonus row", () => {
  it("CAT's words are not claimers", () => {
    for (const w of ["Wait", "waiting", "unclaimed", "None", "loading"]) expect(cleanClaimer(w)).toBe(null);
    expect(cleanClaimer("Sk8trix")).toBe("Sk8trix");
  });
  it("'Wait' in the bonus row pins nothing", () => {
    let s = apply(initialState(), { type: "war", on: true, sig: 2 });
    s = apply(s, { type: "chain", count: 3, timer: 200, nextBonus: 10, claimer: "Wait" });
    expect(s.chain.claimer).toBe(null);
    expect(s.slots).toHaveLength(0);
  });
});

describe("no chain running: the queue waits", () => {
  it("timer at 0: no alert, standby, no time estimates, cards kept", () => {
    let s = apply(initialState(), { type: "chain", count: 3, timer: 20 });
    s = apply(s, { type: "join" });
    s = apply(s, { type: "join" }, T0, { name: "Mo", role: "member" });
    expect(alertFor(s.chain, T0, CONFIG)).toBe("atRisk");
    const later = T0 + 25000;
    expect(alertFor(s.chain, later, CONFIG)).toBe(null);
    const v = view(s, KIWI, later, CONFIG);
    expect(v.chain.standby).toBe(true);
    expect(v.slots.filter((c) => c.id)).toHaveLength(2);
    expect(v.slots.every((c) => c.eta == null)).toBe(true);
  });
  it("chain back to 0: cards stay, standby until the next chain", () => {
    let s = apply(initialState(), { type: "chain", count: 3, timer: 5 });
    s = apply(s, { type: "join" });
    s = apply(s, { type: "chain", count: 0, timer: 0 }, T0 + 6000);
    expect(s.chain.count).toBe(0);
    let v = view(s, KIWI, T0 + 6000, CONFIG);
    expect(v.chain.standby).toBe(true);
    expect(v.slots[0].owner).toBe("KiwiGuy26");
    expect(v.slots[0].n).toBe(1);
    s = apply(s, { type: "chain", count: 1, timer: 300 }, T0 + 60000);
    v = view(s, KIWI, T0 + 60000, CONFIG);
    expect(v.chain.standby).toBe(false);
    expect(v.slots[0].eta).not.toBe(undefined);
  });
  it("a running chain is not standby", () => {
    const s = apply(initialState(), { type: "chain", count: 12, timer: 200 });
    expect(view(s, KIWI, T0, CONFIG).chain.standby).toBe(false);
  });
});
