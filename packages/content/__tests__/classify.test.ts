import { describe, expect, it } from "vitest";
import { classify } from "../src/classifier/classify";
import { normalizeAttributes } from "../src/classifier/normalize";
import { CardDefinitionSchema } from "../src/schema";
import type { CollectionRegistryEntry } from "../src/registry/schema";

function sparseEntry(collectionSlug: string): CollectionRegistryEntry {
  return {
    collectionSlug,
    contractAddress: "0x1111111111111111111111111111111111111111",
    chainId: 8453,
    displayName: "Worked Example",
    policy: "generic",
    richTraitKeys: [],
    traitMappingRules: [],
    reviewedBy: "content-team",
    reviewedAt: "2026-09-17",
  };
}

describe("classify — worked examples", () => {
  it("a sparse Common design classifies as a Spell with the plan's expected generic-bank effect (collection slug chosen so the permuted-ladder roll lands Spell)", () => {
    // Finding #8's rewrite: the sparse Spell-vs-Artifact roll is now
    // `(ladderIndex(rarity) + fnv1a32(collectionSlug) % 5) % 5`, even ->
    // Spell — for `collectionSlug: "worked-example-2"`,
    // `fnv1a32("worked-example-2") % 5 === 2`, and Common's ladder index
    // is 0, so position 2 -> Spell (verified by a scratch script during
    // this rewrite; re-verified here as the actual test assertion, not
    // re-derived by the test). Its effect-bank variant index is 1
    // ("draw self 1"), not 0 — both numbers changed from the pre-finding-#8
    // version of this test because the roll's SEED changed (collection
    // slug alone, not the full design key) even though the roll's OUTCOME
    // (Spell) happens to match.
    const entry = sparseEntry("worked-example-2");
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
    ]);
    const definition = classify(normalized, entry);

    expect(definition.id).toBe("worked-example-2/common-generic");
    expect(definition.type).toBe("Spell");
    expect(definition.manaCost).toBe(1);
    expect(definition.keywords).toEqual([]);
    expect(definition.effects).toEqual([
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "draw", side: "self", amount: 1 },
      },
    ]);
    expect(() => CardDefinitionSchema.parse(definition)).not.toThrow();
  });

  // NOTE (finding #2/#3): these worked examples used to exercise the
  // REAL `jbm-ohio-city` registry entry, which an earlier review had
  // (wrongly — see that collection's own registry notes) marked rich
  // with a speculative "crime" lexicon. `jbm-ohio-city` is confirmed
  // generic/sparse against live data now, so these tests exercise
  // `classify()`'s rich/lexicon mechanism generically, against a local
  // synthetic entry, rather than asserting anything about one specific
  // real collection.
  function richEntryWithLexicon(): CollectionRegistryEntry {
    return {
      ...sparseEntry("worked-example-rich"),
      policy: "allowlisted",
      richTraitKeys: ["crime"],
      traitMappingRules: [
        {
          traitKey: "crime",
          traitValue: "forgery",
          effect: {
            trigger: { kind: "deathrattle" },
            effect: {
              kind: "summon",
              side: "self",
              definitionId: "synthetic/token-1-1",
              count: 1,
            },
          },
        },
      ],
    };
  }

  it("a rich Legendary design with a mapped custom-trait value classifies as a Creature 7/6/7 with the lexicon's deathrattle, plus a Legendary-pool keyword", () => {
    const entry = richEntryWithLexicon();
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Legendary" },
      { trait_type: "crime", value: "forgery" },
    ]);
    const definition = classify(normalized, entry, {
      computedMetadataId: "69815149652fe76ed43ccf50",
    });

    expect(definition.type).toBe("Creature");
    expect(definition.manaCost).toBe(7);
    expect(definition.attack).toBe(6);
    expect(definition.health).toBe(7);
    expect(definition.rarity).toBe("Legendary");

    // The lexicon's deathrattle is present alongside the baseline keyword
    // pool pick (Legendary pool: DivineShield | Windfury | Taunt).
    expect(definition.effects).toContainEqual({
      trigger: { kind: "deathrattle" },
      effect: {
        kind: "summon",
        side: "self",
        definitionId: "synthetic/token-1-1",
        count: 1,
      },
    });
    expect(definition.keywords.length).toBeGreaterThanOrEqual(1);
    for (const keyword of definition.keywords) {
      expect(["DivineShield", "Windfury", "Taunt"]).toContain(keyword);
    }
    expect(() => CardDefinitionSchema.parse(definition)).not.toThrow();
  });

  it("an unmapped rich custom trait value produces a vanilla-lexicon (baseline-keyword-only) Creature — no throw, no guessed effect", () => {
    const entry = richEntryWithLexicon();
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "crime", value: "jaywalking" },
    ]);
    const definition = classify(normalized, entry, {
      computedMetadataId: "69815149652fe76ed43ccf51",
    });
    expect(definition.type).toBe("Creature");
    expect(definition.effects).toEqual([]);
  });

  it("a design carrying registry.editionOverride's traitKey becomes a Creature at forcedRarity, named by its displayName folded with its edition value, regardless of its own on-chain rarity (finding #2, name/id folding per finding NEW-3)", () => {
    const entry: CollectionRegistryEntry = {
      ...sparseEntry("worked-example-edition"),
      editionOverride: { traitKey: "edition", forcedRarity: "Legendary" },
    };
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Mythic" },
      { trait_type: "Edition", value: "1 of 1" },
    ]);
    const definition = classify(normalized, entry, {
      displayName: "Worked Example #1",
      computedMetadataId: "69815149652fe76ed43ccf52",
    });

    // REWRITTEN (finding NEW-3, verified against real rotten-riches data):
    // this used to assert the id was the bare stripped displayName
    // ("worked-example-edition/worked-example") and the name was the raw
    // per-token numbered label ("Worked Example #1") — exactly the real
    // bug: rotten-riches' 5 real edition designs all strip down to the
    // SAME base ("Rotten Riches"), so both the id and the displayed name
    // were indistinguishable across all 5 real one-of-ones. Both now fold
    // in the design's own edition value.
    expect(definition.id).toBe(
      "worked-example-edition/worked-example-1-of-1-69815149652fe76ed43ccf52",
    );
    expect(definition.type).toBe("Creature");
    expect(definition.rarity).toBe("Legendary");
    expect(definition.manaCost).toBe(7);
    expect(definition.attack).toBe(6);
    expect(definition.health).toBe(7);
    expect(definition.name).toBe("Worked Example (1 of 1)");
    expect(() => CardDefinitionSchema.parse(definition)).not.toThrow();
  });

  it("two edition-override designs sharing a stripped base displayName get distinct ids/names once folded (finding NEW-3 regression)", () => {
    // This is the exact shape of the real bug: rotten-riches' 5 real
    // designs are named "Rotten Riches #1".."#5" — `stripTokenNumber`
    // collapses ALL of them to "Rotten Riches" before this fix ever
    // looked at the `Edition` trait, so two DIFFERENT one-of-ones
    // computed the IDENTICAL natural design key and had to be told apart
    // by `buildContent.ts`'s vendor-id disambiguation suffix instead of
    // by anything meaningful.
    const entry: CollectionRegistryEntry = {
      ...sparseEntry("worked-example-edition-3"),
      editionOverride: { traitKey: "edition", forcedRarity: "Legendary" },
    };
    const first = classify(
      normalizeAttributes([
        { trait_type: "Rarity", value: "Mythic" },
        { trait_type: "Edition", value: "1 of 1" },
      ]),
      entry,
      {
        displayName: "Worked Example #1",
        computedMetadataId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      },
    );
    const second = classify(
      normalizeAttributes([
        { trait_type: "Rarity", value: "Mythic" },
        { trait_type: "Edition", value: "2 of 4" },
      ]),
      entry,
      {
        displayName: "Worked Example #2",
        computedMetadataId: "bbbbbbbbbbbbbbbbbbbbbbbb",
      },
    );
    expect(first.id).not.toBe(second.id);
    expect(first.name).not.toBe(second.name);
    expect(first.id).toBe(
      "worked-example-edition-3/worked-example-1-of-1-aaaaaaaaaaaaaaaaaaaaaaaa",
    );
    expect(second.id).toBe(
      "worked-example-edition-3/worked-example-2-of-4-bbbbbbbbbbbbbbbbbbbbbbbb",
    );
  });

  it("a design with no editionOverride match keeps its real on-chain rarity", () => {
    const entry: CollectionRegistryEntry = {
      ...sparseEntry("worked-example-edition-2"),
      editionOverride: { traitKey: "edition", forcedRarity: "Legendary" },
    };
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
    ]);
    const definition = classify(normalized, entry);
    expect(definition.rarity).toBe("Common");
    expect(definition.id).toBe("worked-example-edition-2/common-generic");
  });

  it("is a pure function: the same (normalized, registryEntry) always produces the same definition", () => {
    const entry = sparseEntry("purity-check");
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Epic" },
    ]);
    const a = classify(normalized, entry);
    const b = classify(normalized, entry);
    expect(a).toEqual(b);
  });

  it("a sparse design's name never leaks one representative token's own number", () => {
    const entry = sparseEntry("name-safety");
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Rare" },
    ]);
    const definition = classify(normalized, entry, {
      displayName: "Name Safety #4821",
    });
    expect(definition.name).not.toContain("#4821");
  });

  it("throws when normalized attributes have no recognized rarity", () => {
    const entry = sparseEntry("no-rarity");
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Unopened" },
    ]);
    expect(() => classify(normalized, entry)).toThrow(/no recognized Rarity/);
  });
});
