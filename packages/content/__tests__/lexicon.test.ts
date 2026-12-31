import { describe, expect, it } from "vitest";
import { applyLexicon } from "../src/classifier/lexicon";
import { normalizeAttributes } from "../src/classifier/normalize";
import type { CollectionRegistryEntry } from "../src/registry/schema";

function entryWithRules(
  traitMappingRules: CollectionRegistryEntry["traitMappingRules"],
): CollectionRegistryEntry {
  return {
    collectionSlug: "test-lexicon",
    contractAddress: "0x1111111111111111111111111111111111111111",
    chainId: 8453,
    displayName: "Test Lexicon",
    policy: "allowlisted",
    richTraitKeys: ["game", "crime"],
    traitMappingRules,
    reviewedBy: "content-team",
    reviewedAt: "2026-09-17",
  };
}

describe("applyLexicon", () => {
  it("maps a matching exact traitKey/traitValue to its keyword", () => {
    const entry = entryWithRules([
      { traitKey: "crime", traitValue: "assault", keyword: "Charge" },
    ]);
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "crime", value: "assault" },
    ]);
    const result = applyLexicon(normalized, entry);
    expect(result.keywords).toEqual(["Charge"]);
    expect(result.effects).toEqual([]);
  });

  it("maps a matching rule to an effect binding", () => {
    const effect = {
      trigger: { kind: "battlecry" as const },
      effect: {
        kind: "silence" as const,
        selector: { kind: "chosen" as const },
      },
    };
    const entry = entryWithRules([
      { traitKey: "crime", traitValue: "grand theft", effect },
    ]);
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "crime", value: "grand theft" },
    ]);
    const result = applyLexicon(normalized, entry);
    expect(result.effects).toEqual([effect]);
  });

  it("an unmapped custom trait value maps to nothing", () => {
    const entry = entryWithRules([
      { traitKey: "crime", traitValue: "assault", keyword: "Charge" },
    ]);
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "crime", value: "jaywalking" },
    ]);
    const result = applyLexicon(normalized, entry);
    expect(result.keywords).toEqual([]);
    expect(result.effects).toEqual([]);
  });

  it("an unmapped custom trait KEY (not in any rule at all) maps to nothing", () => {
    const entry = entryWithRules([
      { traitKey: "crime", traitValue: "assault", keyword: "Charge" },
    ]);
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "totally-unrelated-trait", value: "whatever" },
    ]);
    const result = applyLexicon(normalized, entry);
    expect(result.keywords).toEqual([]);
    expect(result.effects).toEqual([]);
  });

  it("a wildcard traitValue ('*') matches every value for that key", () => {
    const entry = entryWithRules([
      { traitKey: "game", traitValue: "*", keyword: "Charge" },
    ]);
    for (const gameName of ["sonic", "mario", "literally-anything"]) {
      const normalized = normalizeAttributes([
        { trait_type: "Rarity", value: "Common" },
        { trait_type: "game", value: gameName },
      ]);
      expect(applyLexicon(normalized, entry).keywords).toEqual(["Charge"]);
    }
  });

  it("an exact-value rule takes precedence over a wildcard rule for the same key", () => {
    const entry = entryWithRules([
      { traitKey: "game", traitValue: "*", keyword: "Charge" },
      { traitKey: "game", traitValue: "sonic", keyword: "Windfury" },
    ]);
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "game", value: "sonic" },
    ]);
    expect(applyLexicon(normalized, entry).keywords).toEqual(["Windfury"]);

    const other = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "game", value: "mario" },
    ]);
    expect(applyLexicon(other, entry).keywords).toEqual(["Charge"]);
  });

  it("injection-shaped trait values never reach a keyword/effect — they only ever act as an opaque lookup key that fails to match", () => {
    const entry = entryWithRules([
      { traitKey: "crime", traitValue: "assault", keyword: "Charge" },
    ]);
    const hostileValues = [
      "assault<script>alert(1)</script>",
      "__proto__",
      "constructor",
      "assault; DROP TABLE cards;",
      '{"kind":"destroy"}',
    ];
    for (const value of hostileValues) {
      const normalized = normalizeAttributes([
        { trait_type: "Rarity", value: "Common" },
        { trait_type: "crime", value },
      ]);
      const result = applyLexicon(normalized, entry);
      expect(result.keywords).toEqual([]);
      expect(result.effects).toEqual([]);
    }
  });

  it("never emits a duplicate keyword when multiple matched rules grant the same one", () => {
    const entry = entryWithRules([
      { traitKey: "crime", traitValue: "assault", keyword: "Charge" },
      { traitKey: "game", traitValue: "*", keyword: "Charge" },
    ]);
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "crime", value: "assault" },
      { trait_type: "game", value: "sonic" },
    ]);
    expect(applyLexicon(normalized, entry).keywords).toEqual(["Charge"]);
  });
});
