// Page readers of the userscript, run on the two saved Torn pages (2026-12-05).
// The readers block is cut out of the userscript, so the test runs the exact code members install.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { CONFIG } from "../src/config.js";

const script = readFileSync(new URL("../../userscript/chain-queue.user.js", import.meta.url), "utf8");
const block = script.slice(script.indexOf("/* READERS:BEGIN */"), script.indexOf("/* READERS:END */"));
const Readers = new Function(block + "\nreturn Readers;")();
const sel = CONFIG.selectors;

const page = (name) =>
  parseHTML(readFileSync(new URL("../../test-e2e/fixtures/" + name, import.meta.url), "utf8")).document;
const rank = page("war-rank.html");
const chainView = page("war-chain.html");

describe("text parsers", () => {
  it("reads the chain timer", () => {
    expect(Readers.parseTimer("04:35")).toBe(275);
    expect(Readers.parseTimer("1:02:03")).toBe(3723);
    expect(Readers.parseTimer("00:00")).toBe(0);
    expect(Readers.parseTimer("soon")).toBe(null);
  });
  it("reads counts with commas", () => {
    expect(Readers.parseCount("1,234")).toBe(1234);
    expect(Readers.parseCount("")).toBe(null);
  });
  it("reads the bonus row, claimed or not", () => {
    expect(Readers.parseBonus("Next bonus (250): unclaimed [claim]")).toEqual({ nextBonus: 250, claimer: null });
    expect(Readers.parseBonus("Next bonus (1,000): Hashul [unclaim]")).toEqual({ nextBonus: 1000, claimer: "Hashul" });
    expect(Readers.parseBonus("Next bonus (500): claimed by KiwiGuy26")).toEqual({ nextBonus: 500, claimer: "KiwiGuy26" });
    expect(Readers.parseBonus("nothing here")).toBe(null);
  });
  it("CAT's words in the bonus row are not player names", () => {
    expect(Readers.parseBonus("Next bonus (10): Wait")).toEqual({ nextBonus: 10, claimer: null });
    expect(Readers.parseBonus("Next bonus (10): Wait...")).toEqual({ nextBonus: 10, claimer: null });
    expect(Readers.parseBonus("Next bonus (10): waiting for chain")).toEqual({ nextBonus: 10, claimer: null });
    expect(Readers.parseBonus("Next bonus (25): claimed by Sk8trix")).toEqual({ nextBonus: 25, claimer: "Sk8trix" });
  });
  it("reads Recent attacks ages", () => {
    expect(Readers.parseAge("33 s")).toBe(33);
    expect(Readers.parseAge("3 m")).toBe(180);
    expect(Readers.parseAge("1 h")).toBe(3600);
  });
  it("reads CAT call states", () => {
    expect(Readers.parseCallState("other:RoelerNL:5bf6a10c-1b54:online")).toEqual({ mine: false, caller: "RoelerNL", callId: "5bf6a10c-1b54" });
    expect(Readers.parseCallState("my:Hashul:4ca7c8ce-9a89:")).toEqual({ mine: true, caller: "Hashul", callId: "4ca7c8ce-9a89" });
    expect(Readers.parseCallState("none:locked")).toBe(null);
    expect(Readers.parseCallState("other:bad name:x:online")).toBe(null);
  });
});

describe("player list view (#/war/rank)", () => {
  it("reads the chain box and bonus", () => {
    expect(Readers.chain(rank, sel)).toEqual({ count: 398, timer: 275, nextBonus: 500, claimer: null });
  });
  it("reads every call, ours and others", () => {
    const calls = Readers.calls(rank, sel);
    expect(calls).toHaveLength(5);
    expect(calls).toContainEqual({
      callId: "4ca7c8ce-9a89-4e60-a688-6d955a8bdd17",
      caller: "Hashul",
      targetId: 4284307,
      targetName: "TouchIfYouCan",
      mine: true,
    });
    expect(calls.map((c) => c.caller).sort()).toEqual(["Bambi-mike", "Hashul", "RoelerNL", "ixOctober", "m00sehead"]);
  });
  it("reads enemy statuses from the status class", () => {
    const t = Readers.targets(rank, sel);
    expect(t).toHaveLength(20);
    const by = Object.fromEntries(t.map((x) => [x.id, x.status]));
    expect(by[3678388]).toBe("Okay");
    expect(by[4091205]).toBe("Hospital"); // shows a countdown, not the word
    expect(by[4030332]).toBe("Abroad"); // shows "South Africa"
    expect(by[4546351]).toBe("Traveling");
  });
  it("reads the hospital countdown (seconds left)", () => {
    const t = Object.fromEntries(Readers.targets(rank, sel).map((x) => [x.id, x]));
    expect(t[4091205].outIn).toBe(18 * 60 + 45); // 00:18:45
    expect(t[4436707].status).toBe("Hospital"); // shows the word, no countdown
    expect(t[4436707].outIn).toBeUndefined();
    expect(t[3678388].outIn).toBeUndefined(); // Okay
  });
  it("reads our own members", () => {
    const m = Readers.members(rank, sel);
    expect(m).toHaveLength(26);
    expect(m).toContain("Hashul");
    expect(m).toContain("KiwiGuy26");
  });
  it("reads the kill feed line with its time", () => {
    const kf = Readers.killFeed(rank, sel);
    expect(kf).toHaveLength(1);
    expect(kf[0]).toMatchObject({ tag: "STOLEN", hitter: "Sk8trix", victim: "Feistyfee", target: "LockeCole", ts: 1796468840368 });
  });
  it("sees the war: CAT's war bar says War: on", () => {
    expect(Readers.war(rank, sel)).toBe(true);
  });
  it("has no Recent attacks here", () => {
    expect(Readers.attacks(rank, sel)).toEqual([]);
  });
});

describe("chain view (#/war/chain)", () => {
  it("reads the chain box", () => {
    expect(Readers.chain(chainView, sel)).toEqual({ count: 217, timer: 65, nextBonus: 250, claimer: null });
  });
  it("reports no calls and no enemies (so it never wipes the worker's list)", () => {
    expect(Readers.calls(chainView, sel)).toBe(null);
    expect(Readers.targets(chainView, sel)).toBe(null);
  });
  it("CAT's bonus row alone is not a war sign (CAT shows it with no war too)", () => {
    // This trimmed page lost Torn's war box, so nothing here says war.
    expect(Readers.war(chainView, sel)).toBe(false);
  });
  it("reads Recent attacks: hits with numbers, failed attacks as --", () => {
    const rows = Readers.attacks(chainView, sel);
    expect(rows).toHaveLength(10);
    const hits = rows.filter((r) => !r.lost);
    expect(hits.map((r) => r.n)).toEqual([217, 216, 215, 214, 213]);
    expect(hits[0]).toMatchObject({ n: 217, hitter: "KiwiGuy26", target: "AdvanceEPIC", hitterFaction: 50424, respect: 4.05, ageSec: 180 });
    const lost = rows.filter((r) => r.lost);
    expect(lost).toHaveLength(5);
    expect(lost[0]).toMatchObject({ n: null, hitter: "NATENIGHTMARE", target: "kabab1", hitterFaction: 50424, respect: -1.76, ageSec: 33 });
    expect(rows.every((r) => r.key.includes("attackLog"))).toBe(true);
  });
});

describe("chain view, war declared but not started (saved 2026-12-09)", () => {
  // Torn's war box says "waiting" (2 days 23 h to go). CAT still shows its bonus row and filter.
  const html = readFileSync(new URL("../../test-e2e/fixtures/prewar-chain.html", import.meta.url), "utf8");
  const doc = parseHTML(html).document;
  it("no war yet: the war box is waiting", () => {
    expect(doc.querySelector(sel.warBox)).not.toBe(null);
    expect(doc.querySelector(sel.bonusClaimRow)).not.toBe(null);
    expect(Readers.war(doc, sel)).toBe(false);
  });
  it("war on once the war box is no longer waiting", () => {
    const running = parseHTML(html.replace(/waiting___/g, "active___")).document;
    expect(Readers.war(running, sel)).toBe(true);
  });
  it("no war box at all: no war", () => {
    const none = parseHTML(html).document;
    for (const el of none.querySelectorAll(sel.warBox)) el.remove();
    expect(Readers.war(none, sel)).toBe(false);
  });
  it("reads the chain box and Recent attacks", () => {
    expect(Readers.chain(doc, sel)).toEqual({ count: 3, timer: 5, nextBonus: 10, claimer: null });
    expect(Readers.attacks(doc, sel).length).toBeGreaterThan(0);
  });
});

describe("war over (saved 2026-12-13, war won)", () => {
  // A finished war box has no state class: only WINNER / LOSER text. v0.9.8 read it as a war that never ended.
  const html = readFileSync(new URL("../../test-e2e/fixtures/postwar-rank.html", import.meta.url), "utf8");
  it("WINNER / LOSER: no war", () => {
    const doc = parseHTML(html).document;
    expect(doc.querySelector(sel.warBox)).not.toBe(null);
    expect(Readers.war(doc, sel)).toBe(false);
  });
  it("same box during the war (no WINNER / LOSER yet): war on", () => {
    const doc = parseHTML(html.replace(/<span class="resultText___[^"]*">[A-Z]+<\/span>/g, "")).document;
    expect(Readers.war(doc, sel)).toBe(true);
  });
});
