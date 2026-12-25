import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { classify } from "../src/classifier/classify";
import { designKey } from "../src/classifier/designKey";
import { normalizeAttributes } from "../src/classifier/normalize";
import { applyLexicon } from "../src/classifier/lexicon";
import type { CollectionRegistryEntry } from "../src/registry/schema";
import { CardDefinitionSchema } from "../src/schema";

/**
 * Finding #12's fast-check property tests: classify determinism,
 * design-key stability under attribute order permutation, injection
 * strings never reaching vocabulary, and roll distribution (finding #8's
 * "a collection with >= 3 rarities yields both types" mix guarantee)
 * over many synthetic collections.
 */

const RARITIES = ["Common", "Rare", "Epic", "Legendary", "Mythic"] as const;

function sparseEntry(collectionSlug: string): CollectionRegistryEntry {
  return {
    collectionSlug,
    contractAddress: "0x1111111111111111111111111111111111111111",
    chainId: 8453,
    displayName: "Property Test Collection",
    policy: "generic",
    richTraitKeys: [],
    traitMappingRules: [],
    reviewedBy: "content-team",
    reviewedAt: "2026-09-17",
  };
}

function richEntry(collectionSlug: string): CollectionRegistryEntry {
  return {
    ...sparseEntry(collectionSlug),
    policy: "allowlisted",
    richTraitKeys: ["name", "crime"],
    traitMappingRules: [
      { traitKey: "crime", traitValue: "assault", keyword: "Charge" },
    ],
  };
}

// A restrictive slug alphabet keeps `collectionSlug`s realistic
// (lowercase-kebab, like every real registry entry) without fast-check
// spending its whole budget on pathological unicode slugs a real
// collection slug would never be.
const slugArb = fc
  .stringMatching(/^[a-z][a-z0-9-]{2,20}$/)
  .filter((s) => s.length > 0);

const rarityArb = fc.constantFrom(...RARITIES);

// A 24-hex-char ObjectId-shaped string — Phase 2c's rich-design identity
// key. Any value works for these determinism/order-independence
// properties; varying it per run also confirms nothing here accidentally
// depends on one specific fixed id.
const computedMetadataIdArb = fc
  .array(fc.integer({ min: 0, max: 15 }), { minLength: 24, maxLength: 24 })
  .map((digits) => digits.map((d) => d.toString(16)).join(""));

describe("classify — determinism (finding #12)", () => {
  it("the same (normalized, registryEntry, opts) always produces the same definition, for arbitrary sparse inputs", () => {
    fc.assert(
      fc.property(slugArb, rarityArb, (slug, rarity) => {
        const entry = sparseEntry(slug);
        const normalized = normalizeAttributes([
          { trait_type: "Rarity", value: rarity },
        ]);
        const a = classify(normalized, entry);
        const b = classify(normalized, entry);
        expect(a).toEqual(b);
        expect(() => CardDefinitionSchema.parse(a)).not.toThrow();
      }),
    );
  });

  it("the same (normalized, registryEntry, computedMetadataId) always produces the same definition, for arbitrary rich inputs", () => {
    fc.assert(
      fc.property(
        slugArb,
        rarityArb,
        fc.string({ minLength: 1, maxLength: 40 }),
        computedMetadataIdArb,
        (slug, rarity, name, computedMetadataId) => {
          const entry = richEntry(slug);
          const normalized = normalizeAttributes([
            { trait_type: "Rarity", value: rarity },
            { trait_type: "name", value: name },
          ]);
          if (!normalized.custom.name) return; // sanitized down to empty — not a rich design
          const a = classify(normalized, entry, { computedMetadataId });
          const b = classify(normalized, entry, { computedMetadataId });
          expect(a).toEqual(b);
        },
      ),
    );
  });
});

describe("designKey — stability under attribute order permutation (finding #12)", () => {
  it("a rich design's id never depends on the order its attributes were listed in", () => {
    fc.assert(
      fc.property(
        slugArb,
        rarityArb,
        fc.string({ minLength: 1, maxLength: 30 }),
        fc.string({ minLength: 1, maxLength: 30 }),
        computedMetadataIdArb,
        (slug, rarity, name, crime, computedMetadataId) => {
          const entry = richEntry(slug);
          const rarityAttr = { trait_type: "Rarity", value: rarity };
          const nameAttr = { trait_type: "name", value: name };
          const crimeAttr = { trait_type: "crime", value: crime };

          const forward = normalizeAttributes([
            rarityAttr,
            nameAttr,
            crimeAttr,
          ]);
          const reversed = normalizeAttributes([
            crimeAttr,
            nameAttr,
            rarityAttr,
          ]);
          const shuffled = normalizeAttributes([
            nameAttr,
            rarityAttr,
            crimeAttr,
          ]);

          if (!forward.custom.name) return; // sanitized to empty — skip

          const idForward = designKey(forward, entry, { computedMetadataId });
          const idReversed = designKey(reversed, entry, { computedMetadataId });
          const idShuffled = designKey(shuffled, entry, { computedMetadataId });
          expect(idReversed).toBe(idForward);
          expect(idShuffled).toBe(idForward);
        },
      ),
    );
  });
});

describe("lexicon — injection strings never reach a keyword/effect (finding #12)", () => {
  const HOSTILE_FRAGMENTS = [
    "<script>",
    "__proto__",
    "constructor",
    "; DROP TABLE cards;",
    '{"kind":"destroy"}',
    "${process.exit(1)}",
  ];

  it("an arbitrary hostile-shaped custom trait value only ever exactly-matches a real rule or matches nothing", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...HOSTILE_FRAGMENTS),
        fc.string({ maxLength: 20 }),
        (fragment, suffix) => {
          const entry = richEntry("hostile-test");
          const value = `${fragment}${suffix}`;
          const normalized = normalizeAttributes([
            { trait_type: "Rarity", value: "Common" },
            { trait_type: "crime", value },
          ]);
          const result = applyLexicon(normalized, entry);
          // The only registered rule is `crime: "assault" -> Charge`. A
          // hostile value can only ever land here by EXACT sanitized-value
          // match (impossible for these fragments once sanitized/
          // lowercased) — it must never produce a keyword/effect by
          // partial match, interpolation, or coercion.
          if (normalized.custom.crime === "assault") {
            expect(result.keywords).toEqual(["Charge"]);
          } else {
            expect(result.keywords).toEqual([]);
            expect(result.effects).toEqual([]);
          }
        },
      ),
    );
  });

  it("classify() on an arbitrary hostile custom trait value never throws and never emits an effect kind outside the engine vocabulary", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...HOSTILE_FRAGMENTS),
        rarityArb,
        computedMetadataIdArb,
        (fragment, rarity, computedMetadataId) => {
          const entry = richEntry("hostile-classify-test");
          const normalized = normalizeAttributes([
            { trait_type: "Rarity", value: rarity },
            { trait_type: "name", value: "Hostile Name" },
            { trait_type: "crime", value: fragment },
          ]);
          const definition = classify(normalized, entry, { computedMetadataId });
          expect(() => CardDefinitionSchema.parse(definition)).not.toThrow();
        },
      ),
    );
  });
});

describe("classify — sparse Spell/Artifact mix guarantee (finding #8, #12)", () => {
  it("a synthetic collection with a contiguous run of >= 3 rarities (in cyclic ladder order) always gets both Spell and Artifact", () => {
    // Finding #8's literal guarantee is ">= 3 rarities", not ">= 2": the
    // permuted-ladder alternation is a 2-coloring of a 5-CYCLE, and a
    // cycle of ODD length can never be perfectly bipartite — exactly one
    // adjacent pair in the cycle (wherever the cycle "wraps") necessarily
    // shares a color. A length-2 window can land exactly on that one
    // same-parity pair (verified: this test failed at runLength 2 with a
    // real counterexample, `fc`'s own shrinker found `["ama0cal", 1, 2]`,
    // before this comment/minLength fix); a length-3-or-more window
    // always spans at least one OTHER, alternating step too, since there
    // is only ever one non-alternating step around the whole cycle — so
    // it can never be monochromatic. `min: 3` here is that finding's own
    // literal claim, not a weakened assertion.
    fc.assert(
      fc.property(
        slugArb,
        fc.integer({ min: 0, max: RARITIES.length - 1 }),
        fc.integer({ min: 3, max: RARITIES.length }),
        (slug, start, runLength) => {
          const entry = sparseEntry(slug);
          const types = new Set<string>();
          for (let i = 0; i < Math.min(runLength, RARITIES.length); i++) {
            const rarity = RARITIES[(start + i) % RARITIES.length]!;
            const normalized = normalizeAttributes([
              { trait_type: "Rarity", value: rarity },
            ]);
            types.add(classify(normalized, entry).type);
          }
          expect(types.has("Spell")).toBe(true);
          expect(types.has("Artifact")).toBe(true);
        },
      ),
    );
  });

  it("over many synthetic collections, both Spell and Artifact appear roughly evenly across all 5 rarities combined (distribution sanity, within tolerance)", () => {
    const counts: Record<string, number> = { Spell: 0, Artifact: 0 };
    const SAMPLE_COLLECTIONS = 300;
    for (let i = 0; i < SAMPLE_COLLECTIONS; i++) {
      const entry = sparseEntry(`dist-test-collection-${i}`);
      for (const rarity of RARITIES) {
        const normalized = normalizeAttributes([
          { trait_type: "Rarity", value: rarity },
        ]);
        counts[classify(normalized, entry).type]! += 1;
      }
    }
    const total = counts.Spell! + counts.Artifact!;
    expect(total).toBe(SAMPLE_COLLECTIONS * RARITIES.length);
    const spellShare = counts.Spell! / total;
    // Alternating-parity assignment over a per-collection-permuted ladder
    // is EXACTLY 50/50 in the limit (5 positions, 3 of one type/2 of the
    // other per collection, symmetric across many random offsets) — wide
    // tolerance band since this is a sanity check, not a statistical
    // test of the hash function itself.
    expect(spellShare).toBeGreaterThan(0.35);
    expect(spellShare).toBeLessThan(0.65);
  });
});
