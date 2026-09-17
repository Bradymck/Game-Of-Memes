import { describe, expect, it } from "vitest";
import {
  COLLECTION_REGISTRY,
  getCollectionEntry,
  getCollectionEntryByContractAddress,
  listCollectionSlugs,
  isClassifiable,
  resolveEffectivePolicy,
} from "../src/registry/index";
import { CollectionRegistryEntrySchema } from "../src/registry/schema";
import { SYNTHETIC_TOKENS, syntheticTokenIds } from "../src/registry/tokens";
import { CardDefinitionSchema } from "../src/schema";

const EXPECTED_SLUGS = [
  "based-kids",
  "mythic-y2kgames",
  "unalike-faces",
  "vibe-most-wanted",
  "the-cartel",
  "jbm-ohio-city",
  "rotten-riches",
];

describe("COLLECTION_REGISTRY", () => {
  it("has exactly the 7 known VibeMarket collections", () => {
    expect(COLLECTION_REGISTRY).toHaveLength(7);
    expect(new Set(listCollectionSlugs())).toEqual(new Set(EXPECTED_SLUGS));
  });

  it("every entry validates against CollectionRegistryEntrySchema", () => {
    for (const entry of COLLECTION_REGISTRY) {
      expect(() => CollectionRegistryEntrySchema.parse(entry)).not.toThrow();
    }
  });

  it("every entry is chainId 8453 with a well-formed 0x address", () => {
    for (const entry of COLLECTION_REGISTRY) {
      expect(entry.chainId).toBe(8453);
      expect(entry.contractAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);
    }
  });

  it("no two entries share a contract address", () => {
    const addresses = COLLECTION_REGISTRY.map((e) =>
      e.contractAddress.toLowerCase(),
    );
    expect(new Set(addresses).size).toBe(addresses.length);
  });

  it("reviewedBy is never a real person's name — always the team label", () => {
    for (const entry of COLLECTION_REGISTRY) {
      expect(entry.reviewedBy).toBe("content-team");
    }
  });

  it('none of the 7 collections is policy "blocked" (all reviewed and BoosterDropV2-confirmed)', () => {
    for (const entry of COLLECTION_REGISTRY) {
      expect(entry.policy).not.toBe("blocked");
      expect(isClassifiable(entry.policy)).toBe(true);
    }
  });

  it("exactly the two verified-live rich collections declare richTraitKeys", () => {
    // Finding #2: verified against the live Wield all-metadata endpoint —
    // `mythic-y2kgames` (rich on `game`) and `vibe-most-wanted` (rich on
    // `name`/`crime`). `jbm-ohio-city` was WRONGLY guessed rich by an
    // earlier review and is confirmed generic/sparse now (0 of its 20
    // real designs carry any custom trait).
    const rich = COLLECTION_REGISTRY.filter((e) => e.richTraitKeys.length > 0);
    expect(new Set(rich.map((e) => e.collectionSlug))).toEqual(
      new Set(["mythic-y2kgames", "vibe-most-wanted"]),
    );
  });

  it("rotten-riches is the one collection with an editionOverride, keyed on a trait not in its richTraitKeys", () => {
    const withOverride = COLLECTION_REGISTRY.filter((e) => e.editionOverride);
    expect(withOverride.map((e) => e.collectionSlug)).toEqual([
      "rotten-riches",
    ]);
    for (const entry of withOverride) {
      expect(entry.richTraitKeys).not.toContain(
        entry.editionOverride!.traitKey,
      );
    }
  });

  it("getCollectionEntry / getCollectionEntryByContractAddress resolve consistently (case-insensitive address)", () => {
    const entry = getCollectionEntry("based-kids");
    expect(entry).toBeDefined();
    expect(
      getCollectionEntryByContractAddress(entry!.contractAddress.toUpperCase()),
    ).toEqual(entry);
    expect(getCollectionEntry("does-not-exist")).toBeUndefined();
  });

  it("every traitMappingRules entry's traitKey/traitValue is normalized (lowercase, trimmed)", () => {
    for (const entry of COLLECTION_REGISTRY) {
      for (const rule of entry.traitMappingRules) {
        expect(rule.traitKey).toBe(rule.traitKey.toLowerCase().trim());
        expect(rule.traitValue).toBe(rule.traitValue.toLowerCase().trim());
      }
    }
  });
});

describe("resolveEffectivePolicy", () => {
  it("downgrades an authored generic/allowlisted policy to blocked if the interface wasn't confirmed", () => {
    expect(resolveEffectivePolicy("generic", "failed")).toBe("blocked");
    expect(resolveEffectivePolicy("allowlisted", "not-attempted")).toBe(
      "blocked",
    );
  });

  it("honors an authored generic/allowlisted policy once the interface is confirmed", () => {
    expect(resolveEffectivePolicy("generic", "confirmed")).toBe("generic");
    expect(resolveEffectivePolicy("allowlisted", "confirmed")).toBe(
      "allowlisted",
    );
  });

  it("a blocked policy is never auto-upgraded, regardless of interface detection", () => {
    expect(resolveEffectivePolicy("blocked", "confirmed")).toBe("blocked");
  });
});

describe("SYNTHETIC_TOKENS", () => {
  it("every synthetic token validates against CardDefinitionSchema", () => {
    for (const token of SYNTHETIC_TOKENS) {
      expect(() => CardDefinitionSchema.parse(token)).not.toThrow();
    }
  });

  it("includes the id every 'forgery' lexicon rule summons", () => {
    expect(syntheticTokenIds()).toContain("synthetic/token-1-1");
  });
});
