import { describe, expect, it } from "vitest";
import {
  fnv1a32,
  hashPick,
  hashRoll,
  stableChecksum,
  toHex32,
} from "../src/classifier/hash";

describe("fnv1a32 / hashRoll / hashPick", () => {
  it("is deterministic for the same input", () => {
    expect(fnv1a32("hello")).toBe(fnv1a32("hello"));
    expect(hashRoll("seed-1")).toBe(hashRoll("seed-1"));
  });

  it("hashRoll always returns a value in [0, 100)", () => {
    for (let i = 0; i < 200; i++) {
      const roll = hashRoll(`seed-${i}`);
      expect(roll).toBeGreaterThanOrEqual(0);
      expect(roll).toBeLessThan(100);
    }
  });

  it("hashRoll distribution is not degenerate (roughly spread across the range)", () => {
    const buckets = new Set<number>();
    for (let i = 0; i < 500; i++) {
      buckets.add(Math.floor(hashRoll(`distribution-seed-${i}`) / 10));
    }
    // 10 buckets of width 10 — a healthy hash should hit most of them
    // across 500 samples; a badly degenerate hash (e.g. always 0) would
    // only ever populate one.
    expect(buckets.size).toBeGreaterThan(5);
  });

  it("hashPick always returns an element of the list, deterministically", () => {
    const items = ["a", "b", "c", "d"];
    const picked = hashPick("seed-x", items);
    expect(items).toContain(picked);
    expect(hashPick("seed-x", items)).toBe(picked);
  });

  it("hashPick throws on an empty list", () => {
    expect(() => hashPick("seed", [])).toThrow(/empty list/);
  });

  it("hashPick's distribution over many seeds touches more than one element", () => {
    const items = ["Spell", "Artifact"];
    const picks = new Set<string>();
    for (let i = 0; i < 50; i++) picks.add(hashPick(`seed-${i}`, items));
    expect(picks.size).toBe(2);
  });

  it("toHex32 is stable and zero-padded to 8 hex chars", () => {
    expect(toHex32(0)).toBe("00000000");
    expect(toHex32(fnv1a32("x"))).toHaveLength(8);
  });

  it("stableChecksum is deterministic and sensitive to input changes", () => {
    expect(stableChecksum("abc")).toBe(stableChecksum("abc"));
    expect(stableChecksum("abc")).not.toBe(stableChecksum("abd"));
  });
});
