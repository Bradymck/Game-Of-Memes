import { describe, expect, it } from "vitest";
import { baseStatsForRarity, rarityFromOnChainValue } from "../src/baseStats";
import type { Rarity } from "@gom/engine";

describe("baseStatsForRarity", () => {
  it("returns the plan's exact Creature table", () => {
    expect(baseStatsForRarity("Creature", "Common")).toEqual({
      manaCost: 2,
      attack: 2,
      health: 2,
    });
    expect(baseStatsForRarity("Creature", "Rare")).toEqual({
      manaCost: 3,
      attack: 3,
      health: 3,
    });
    expect(baseStatsForRarity("Creature", "Epic")).toEqual({
      manaCost: 5,
      attack: 4,
      health: 5,
    });
    expect(baseStatsForRarity("Creature", "Legendary")).toEqual({
      manaCost: 7,
      attack: 6,
      health: 7,
    });
    expect(baseStatsForRarity("Creature", "Mythic")).toEqual({
      manaCost: 9,
      attack: 8,
      health: 8,
    });
  });

  it("a Mythic creature never falls back to 1/1/1 — the exact bug this fixes", () => {
    const stats = baseStatsForRarity("Creature", "Mythic");
    expect(stats.attack).not.toBe(1);
    expect(stats.health).not.toBe(1);
    expect(stats.attack).toBeGreaterThan(1);
    expect(stats.health).toBeGreaterThan(1);
  });

  it("Spell and Artifact return a mana cost only, per the plan's table", () => {
    expect(baseStatsForRarity("Spell", "Common").manaCost).toBe(1);
    expect(baseStatsForRarity("Spell", "Mythic").manaCost).toBe(8);
    expect(baseStatsForRarity("Artifact", "Common").manaCost).toBe(2);
    expect(baseStatsForRarity("Artifact", "Mythic").manaCost).toBe(9);
    expect(baseStatsForRarity("Spell", "Common").attack).toBeUndefined();
    expect(baseStatsForRarity("Artifact", "Common").health).toBeUndefined();
  });
});

describe("rarityFromOnChainValue", () => {
  const cases: [number, Rarity][] = [
    [1, "Common"],
    [2, "Rare"],
    [3, "Epic"],
    [4, "Legendary"],
    [5, "Mythic"],
  ];

  it.each(cases)("maps on-chain value %i to %s", (value, expected) => {
    expect(rarityFromOnChainValue(value)).toBe(expected);
  });

  it("throws for an unopened (0) or out-of-range value rather than silently defaulting", () => {
    expect(() => rarityFromOnChainValue(0)).toThrow();
    expect(() => rarityFromOnChainValue(6)).toThrow();
  });
});
