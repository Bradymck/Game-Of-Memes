import { describe, expect, it } from "vitest";
import { STARTER_SET } from "../src/starter";
import {
  deriveDeckFacets,
  collectionLabelForDefinition,
  LEGACY_COLLECTION_LABEL,
  SYNTHETIC_COLLECTION_LABEL,
  STARTER_COLLECTION_LABEL,
} from "../src/deck/facets";
import type { CardDefinition } from "@gom/engine";

describe("collectionLabelForDefinition", () => {
  it("labels a bare starter id as the starter pseudo-collection", () => {
    expect(collectionLabelForDefinition(STARTER_SET[0]!)).toBe(
      STARTER_COLLECTION_LABEL,
    );
  });

  it("labels a legacy/-prefixed id", () => {
    const def = { ...STARTER_SET[0]!, id: "legacy/0xabc-1" };
    expect(collectionLabelForDefinition(def)).toBe(LEGACY_COLLECTION_LABEL);
  });

  it("labels a synthetic/-prefixed id", () => {
    const def = { ...STARTER_SET[0]!, id: "synthetic/token-1-1" };
    expect(collectionLabelForDefinition(def)).toBe(SYNTHETIC_COLLECTION_LABEL);
  });

  it("labels a collection-namespaced id by its slug", () => {
    const def = { ...STARTER_SET[0]!, id: "based-kids/common-generic" };
    expect(collectionLabelForDefinition(def)).toBe("based-kids");
  });
});

describe("deriveDeckFacets", () => {
  it("derives all five facet dimensions from STARTER_SET with correct counts", () => {
    const facets = deriveDeckFacets(STARTER_SET);

    expect(facets.types.map((f) => f.value).sort()).toEqual([
      "Artifact",
      "Creature",
      "Spell",
    ]);
    const total = facets.types.reduce((sum, f) => sum + f.count, 0);
    expect(total).toBe(STARTER_SET.length);

    expect(facets.rarities.map((f) => f.value)).toEqual([
      "Common",
      "Rare",
      "Epic",
      "Legendary",
      "Mythic",
    ]);

    expect(facets.collections).toEqual([
      { value: STARTER_COLLECTION_LABEL, count: STARTER_SET.length },
    ]);

    const costs = facets.costs.map((f) => f.value);
    expect(costs).toEqual([...costs].sort((a, b) => a - b));

    const keywordNames = facets.keywords.map((f) => f.value);
    expect(keywordNames).toContain("Taunt");
  });

  it("is deterministic across calls (stable ordering)", () => {
    const a = deriveDeckFacets(STARTER_SET);
    const b = deriveDeckFacets(STARTER_SET);
    expect(a).toEqual(b);
  });

  it("handles an empty definition list", () => {
    const facets = deriveDeckFacets([]);
    expect(facets).toEqual({
      types: [],
      costs: [],
      collections: [],
      rarities: [],
      keywords: [],
    });
  });

  it("counts multiple collections correctly", () => {
    const defs: CardDefinition[] = [
      { ...STARTER_SET[0]!, id: "based-kids/common-generic" },
      { ...STARTER_SET[0]!, id: "based-kids/rare-generic" },
      { ...STARTER_SET[0]!, id: "the-cartel/common-generic" },
    ];
    const facets = deriveDeckFacets(defs);
    expect(facets.collections).toEqual([
      { value: "based-kids", count: 2 },
      { value: "the-cartel", count: 1 },
    ]);
  });
});
