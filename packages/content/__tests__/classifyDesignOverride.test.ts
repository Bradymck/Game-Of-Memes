import { describe, expect, it, vi } from "vitest";
import type { CollectionRegistryEntry } from "../src/registry/schema";
import { normalizeAttributes } from "../src/classifier/normalize";

/**
 * Finding #3's "(b) an OPTIONAL reviewed per-design table" — isolated in
 * its own file (rather than `classify.test.ts`) because it needs to
 * `vi.mock` `registry/designs/index` (file-scoped, hoisted, would
 * otherwise affect every other test in whichever file it's declared in)
 * to exercise the "an override table entry EXISTS for this design" path
 * without depending on any real collection's table having a populated
 * entry — today's real `registry/designs/vibe-most-wanted.json` ships
 * EMPTY (`{}`, per finding #3's "may be empty or partial"), so a test
 * against the real table could only ever exercise the "no override"
 * path.
 */
vi.mock("../src/registry/designs/index", () => ({
  getDesignOverride: (collectionSlug: string, designNameSlug: string) => {
    if (
      collectionSlug === "worked-example-override" &&
      designNameSlug === "ricky"
    ) {
      return {
        keywords: ["Windfury"],
        effects: [
          {
            trigger: { kind: "battlecry" },
            effect: { kind: "heal", selector: { kind: "heroSelf" }, amount: 2 },
          },
        ],
      };
    }
    return undefined;
  },
}));

// Imported AFTER the mock so `classify.ts`'s own import of
// `getDesignOverride` resolves to the mocked implementation above.
const { classify } = await import("../src/classifier/classify");

function richEntry(): CollectionRegistryEntry {
  return {
    collectionSlug: "worked-example-override",
    contractAddress: "0x2222222222222222222222222222222222222222",
    chainId: 8453,
    displayName: "Worked Example Override",
    policy: "allowlisted",
    richTraitKeys: ["name"],
    traitMappingRules: [],
    reviewedBy: "content-team",
    reviewedAt: "2026-09-17",
  };
}

describe("classify — per-design override table (finding #3)", () => {
  it("merges a matching per-design table entry's keywords/effects on top of the rarity keyword pool", () => {
    const entry = richEntry();
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "name", value: "Ricky" },
    ]);
    const definition = classify(normalized, entry, {
      computedMetadataId: "69815149652fe76ed43ccf50",
    });

    expect(definition.id).toBe(
      "worked-example-override/ricky-69815149652fe76ed43ccf50",
    );
    expect(definition.keywords).toContain("Windfury");
    expect(definition.effects).toContainEqual({
      trigger: { kind: "battlecry" },
      effect: { kind: "heal", selector: { kind: "heroSelf" }, amount: 2 },
    });
  });

  it("a design with no matching table entry is unaffected (no throw, no fabricated effect)", () => {
    const entry = richEntry();
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "name", value: "Nobody In The Table" },
    ]);
    const definition = classify(normalized, entry, {
      computedMetadataId: "69815149652fe76ed43ccf51",
    });
    expect(definition.id).toBe(
      "worked-example-override/nobody-in-the-table-69815149652fe76ed43ccf51",
    );
    expect(definition.effects).toEqual([]);
  });
});
