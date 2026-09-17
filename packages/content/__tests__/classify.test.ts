import { describe, expect, it } from "vitest";
import { classify } from "../src/classifier/classify";
import { normalizeAttributes } from "../src/classifier/normalize";
import { CardDefinitionSchema } from "../src/schema";
import { getCollectionEntry } from "../src/registry/index";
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
  it("a sparse Common design classifies as a Spell with the plan's expected generic-bank effect (seed chosen so the roll lands Spell)", () => {
    // `hashRoll("worked-example-common/common-generic:sparse-type") % 100`
    // is 21 (< Common's 70% Spell threshold) and its effect-bank variant
    // index is 0 ("dealDamage 2 chosen") — verified by a scratch script
    // during this stage's build; re-verified here as the actual test
    // assertion, not re-derived by the test.
    const entry = sparseEntry("worked-example-common");
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
    ]);
    const definition = classify(normalized, entry);

    expect(definition.id).toBe("worked-example-common/common-generic");
    expect(definition.type).toBe("Spell");
    expect(definition.manaCost).toBe(1);
    expect(definition.keywords).toEqual([]);
    expect(definition.effects).toEqual([
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 2 },
      },
    ]);
    expect(() => CardDefinitionSchema.parse(definition)).not.toThrow();
  });

  it("a rich Legendary design with a mapped 'crime' trait classifies as a Creature 7/6/7 with the lexicon's deathrattle, plus a Legendary-pool keyword", () => {
    const entry = getCollectionEntry("jbm-ohio-city");
    expect(entry).toBeDefined();
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Legendary" },
      { trait_type: "name", value: "Ricky the Forger" },
      { trait_type: "crime", value: "forgery" },
    ]);
    const definition = classify(normalized, entry!);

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
    const entry = getCollectionEntry("jbm-ohio-city")!;
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "crime", value: "jaywalking" },
    ]);
    const definition = classify(normalized, entry);
    expect(definition.type).toBe("Creature");
    expect(definition.effects).toEqual([]);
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
