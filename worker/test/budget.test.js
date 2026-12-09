// v0.7.0: fewer requests (repeat reports skipped), reader health warning, daily usage count.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { CONFIG } from "../src/config.js";
import { initialState, reduce, view, callsKey } from "../src/rules.js";
import { tally, usageView, newUsage, utcDay } from "../src/usage.js";

const script = readFileSync(new URL("../../userscript/chain-queue.user.js", import.meta.url), "utf8");
const block = script.slice(script.indexOf("/* READERS:BEGIN */"), script.indexOf("/* READERS:END */"));
const Readers = new Function(block + "\nreturn Readers;")();

const T0 = Date.UTC(2026, 11, 6, 10, 0, 0);
// These tests play during a war (CAT on the page). Chain mode has its own tests.
const warRoom = () => ({ ...initialState(), mode: "war", warSeenAt: T0 });
const KIWI = { name: "KiwiGuy26", role: "member" };
const BOSS = { name: "Boss", role: "leader" };
const WATCHER = { name: "Watch", role: "watcher" };

function apply(state, ev, now = T0, player = KIWI) {
  const r = reduce(state, ev, { now, player, config: CONFIG });
  if (r.error) throw new Error("unexpected error " + r.error);
  return r;
}

describe("repeat hit reports", () => {
  it("drops a second report of the same line (same key)", () => {
    let s = warRoom();
    s = apply(s, { type: "chain", count: 100, timer: 200 }).state;
    const hit = { type: "hit", n: null, hitter: "KiwiGuy26", target: "Foe", result: "hit", key: "HIT|KiwiGuy26|Foe|Foe|123" };
    s = apply(s, hit).state;
    const r = apply(s, hit, T0 + 20000);
    expect(r.state.hits.length).toBe(1);
    expect(r.changed).toBe(false);
  });
  it("tells scripts which hit lines it already has", () => {
    let s = warRoom();
    s = apply(s, { type: "hit", n: 101, hitter: "KiwiGuy26", target: "Foe", result: "hit", key: "link-1" }).state;
    expect(view(s, KIWI, T0, CONFIG).seen.hits).toContain("link-1");
  });
});

describe("what the worker knows (seen)", () => {
  it("calls key is the same in the worker and in the member script", () => {
    let s = warRoom();
    const calls = [
      { callId: "b-2", caller: "KiwiGuy26", targetId: 22, targetName: "Two" },
      { callId: "a-1", caller: "Hashul", targetId: 11, targetName: "One" },
    ];
    s = apply(s, { type: "calls", calls }).state;
    const fromWorker = view(s, KIWI, T0, CONFIG).seen.calls;
    expect(fromWorker).toBe(Readers.callsKey(calls));
    expect(fromWorker).toBe(callsKey(calls));
    expect(fromWorker).toBe("a-1:11:Hashul,b-2:22:KiwiGuy26");
  });
  it("enemy statuses and hospital time left", () => {
    let s = warRoom();
    s = apply(s, { type: "targets", targets: [{ id: 5, status: "Hospital", outIn: 600 }, { id: 6, status: "Okay" }] }).state;
    const seen = view(s, KIWI, T0 + 100000, CONFIG).seen;
    expect(seen.targets).toEqual({ 5: "Hospital", 6: "Okay" });
    expect(seen.hosp).toEqual({ 5: 500 });
  });
  it("a repeat report changes nothing and needs no broadcast", () => {
    let s = warRoom();
    const ev = { type: "targets", targets: [{ id: 5, status: "Okay" }] };
    s = apply(s, ev).state;
    expect(apply(s, ev, T0 + 1000).changed).toBe(false);
  });
});

describe("reader health warning", () => {
  it("flags a missing page part for leaders and Chain watchers, not members", () => {
    let s = warRoom();
    s = apply(s, { type: "health", view: "rank", missing: ["calls"] }, T0, KIWI).state;
    expect(view(s, BOSS, T0 + 120000, CONFIG).health).toEqual([{ part: "calls", by: "KiwiGuy26", ago: 120 }]);
    expect(view(s, WATCHER, T0, CONFIG).health.length).toBe(1);
    expect(view(s, KIWI, T0, CONFIG).health).toBeUndefined();
  });
  it("clears when any member finds the part again", () => {
    let s = warRoom();
    s = apply(s, { type: "health", view: "rank", missing: ["calls", "enemies"] }).state;
    const r = apply(s, { type: "health", view: "rank", missing: ["enemies"] }, T0, BOSS);
    expect(r.changed).toBe(true);
    expect(view(r.state, BOSS, T0, CONFIG).health.map((x) => x.part)).toEqual(["enemies"]);
  });
  it("a chain view report only touches chain view parts", () => {
    let s = warRoom();
    s = apply(s, { type: "health", view: "rank", missing: ["calls"] }).state;
    s = apply(s, { type: "health", view: "chain", missing: [] }).state;
    expect(Object.keys(s.health)).toEqual(["calls"]);
  });
  it("keeps the first reporter and time while still missing", () => {
    let s = warRoom();
    s = apply(s, { type: "health", view: "rank", missing: ["bonus"] }, T0, KIWI).state;
    s = apply(s, { type: "health", view: "rank", missing: ["bonus"] }, T0 + 5000, BOSS).state;
    expect(s.health.bonus).toEqual({ by: "KiwiGuy26", at: T0 });
  });
  it("refuses unknown views", () => {
    const r = reduce(warRoom(), { type: "health", view: "gym", missing: [] }, { now: T0, player: KIWI, config: CONFIG });
    expect(r.error).toBe("bad_health");
  });
  it("Clear keeps the warning (it is about the page, not the queue)", () => {
    let s = warRoom();
    s = apply(s, { type: "health", view: "rank", missing: ["calls"] }).state;
    s = apply(s, { type: "admin", action: "clear" }, T0, BOSS).state;
    expect(Object.keys(s.health)).toEqual(["calls"]);
  });
});

describe("daily usage count", () => {
  it("adds requests and writes, per UTC hour", () => {
    let u = tally(null, T0, { worker: 1, durable: 1 });
    u = tally(u, T0 + 1000, { durable: 1, writes: 2 });
    expect(u).toMatchObject({ day: "2026-12-06", worker: 1, durable: 2, writes: 2 });
    expect(u.hours[10]).toBe(2);
  });
  it("starts again at 00:00 UTC and keeps yesterday's totals", () => {
    let u = tally(null, T0, { worker: 5, durable: 7, writes: 3 });
    u = tally(u, Date.UTC(2026, 11, 7, 0, 5), { durable: 1 });
    expect(u.day).toBe("2026-12-07");
    expect(u.durable).toBe(1);
    expect(u.prev).toEqual({ day: "2026-12-06", worker: 5, durable: 7, writes: 3 });
  });
  it("Settings view: pace per hour and where the day ends", () => {
    let u = newUsage(T0);
    u.hours[7] = 3000;
    u.hours[8] = 3000;
    u.hours[9] = 3000;
    u.durable = 9000;
    const v = usageView(u, Date.UTC(2026, 11, 6, 10, 0, 0), CONFIG.freePlan);
    expect(v.pacePerHour).toBe(Math.round(9000 / (3 + 1 / 60)));
    expect(v.endOfDay).toBeGreaterThan(9000 + 13 * 2900);
    expect(v.resetAt).toBe(Date.UTC(2026, 11, 7));
    expect(v.limits.durableRequests).toBe(100000);
  });
  it("utc day", () => {
    expect(utcDay(Date.UTC(2026, 11, 31, 23, 59))).toBe("2026-12-31");
  });
});
