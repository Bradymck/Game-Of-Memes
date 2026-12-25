import { describe, expect, it } from "vitest";
import type { Keyword, Rarity } from "@gom/engine";
import { pickBaselineKeyword } from "../src/classifier/keywordPool";

const POOLS: Record<Rarity, (Keyword | undefined)[]> = {
  Common: [undefined, "Taunt"],
  Rare: ["Taunt", "Charge"],
  Epic: ["Taunt", "DivineShield", "Charge"],
  Legendary: ["DivineShield", "Windfury", "Taunt"],
  Mythic: ["DivineShield", "Windfury", "Taunt"],
};

describe("pickBaselineKeyword", () => {
  it("is deterministic for the same seed+rarity", () => {
    expect(pickBaselineKeyword("card-1", "Rare")).toBe(
      pickBaselineKeyword("card-1", "Rare"),
    );
  });

  it.each(Object.entries(POOLS) as [Rarity, (Keyword | undefined)[]][])(
    "%s only ever picks from its documented pool",
    (rarity, pool) => {
      for (let i = 0; i < 100; i++) {
        const picked = pickBaselineKeyword(`seed-${i}`, rarity);
        expect(pool).toContain(picked);
      }
    },
  );

  it("Common's pool includes 'no keyword' (undefined) as a real outcome", () => {
    const outcomes = new Set<Keyword | undefined>();
    for (let i = 0; i < 100; i++)
      outcomes.add(pickBaselineKeyword(`c-${i}`, "Common"));
    expect(outcomes.has(undefined)).toBe(true);
  });

  it("Legendary/Mythic never produce Charge (not in their pool)", () => {
    for (let i = 0; i < 100; i++) {
      expect(pickBaselineKeyword(`leg-${i}`, "Legendary")).not.toBe("Charge");
      expect(pickBaselineKeyword(`myth-${i}`, "Mythic")).not.toBe("Charge");
    }
  });
});
