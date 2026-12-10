import { describe, it, expect } from "vitest";
import { tooOld } from "../src/version.js";
import { CONFIG } from "../src/config.js";

describe("oldest script allowed", () => {
  it("refuses scripts that do not say their version (before 0.9.2)", () => {
    for (const v of [null, undefined, "", "abc"]) expect(tooOld(v, CONFIG.minScript)).toBe(true);
  });
  it("refuses older versions, lets the same and newer in", () => {
    expect(tooOld("0.9.1", "0.9.2")).toBe(true);
    expect(tooOld("0.9.2", "0.9.2")).toBe(false);
    expect(tooOld("0.10.0", "0.9.2")).toBe(false);
    expect(tooOld("1.0.0", "0.9.2")).toBe(false);
  });
  it("the newest script is let in", () => {
    expect(tooOld(CONFIG.latestScript, CONFIG.minScript)).toBe(false);
  });
});
