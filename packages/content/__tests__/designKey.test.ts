import { describe, expect, it } from "vitest";
import { designKey, isRichDesign } from "../src/classifier/designKey";
import { normalizeAttributes } from "../src/classifier/normalize";
import type { CollectionRegistryEntry } from "../src/registry/schema";

function sparseEntry(
  overrides: Partial<CollectionRegistryEntry> = {},
): CollectionRegistryEntry {
  return {
    collectionSlug: "test-sparse",
    contractAddress: "0x1111111111111111111111111111111111111111",
    chainId: 8453,
    displayName: "Test Sparse",
    policy: "generic",
    richTraitKeys: [],
    traitMappingRules: [],
    reviewedBy: "content-team",
    reviewedAt: "2026-09-17",
    ...overrides,
  };
}

function richEntry(
  overrides: Partial<CollectionRegistryEntry> = {},
): CollectionRegistryEntry {
  return sparseEntry({
    collectionSlug: "test-rich",
    displayName: "Test Rich",
    policy: "allowlisted",
    richTraitKeys: ["game", "crime"],
    ...overrides,
  });
}

describe("isRichDesign", () => {
  it("is false when no custom trait matches richTraitKeys", () => {
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
    ]);
    expect(isRichDesign(normalized, richEntry())).toBe(false);
  });

  it("is true when a richTraitKeys key has a non-empty value", () => {
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "game", value: "Sonic" },
    ]);
    expect(isRichDesign(normalized, richEntry())).toBe(true);
  });

  it("is false when the registry declares no rich trait keys at all", () => {
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "game", value: "Sonic" },
    ]);
    expect(isRichDesign(normalized, sparseEntry())).toBe(false);
  });
});

describe("designKey — sparse collapsing", () => {
  it("collapses 1000 distinct sparse Common tokens to one design id", () => {
    const entry = sparseEntry();
    const ids = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const normalized = normalizeAttributes([
        { trait_type: "Rarity", value: "Common" },
        { trait_type: "Randomness", value: i },
      ]);
      ids.add(designKey(normalized, entry, `Test Sparse #${i}`));
    }
    expect(ids.size).toBe(1);
    expect([...ids][0]).toBe("test-sparse/common-generic");
  });

  it("produces a distinct id per rarity", () => {
    const entry = sparseEntry();
    const rarities = ["Common", "Rare", "Epic", "Legendary", "Mythic"] as const;
    const ids = rarities.map((rarity) =>
      designKey(
        normalizeAttributes([{ trait_type: "Rarity", value: rarity }]),
        entry,
      ),
    );
    expect(new Set(ids).size).toBe(5);
    expect(ids).toEqual([
      "test-sparse/common-generic",
      "test-sparse/rare-generic",
      "test-sparse/epic-generic",
      "test-sparse/legendary-generic",
      "test-sparse/mythic-generic",
    ]);
  });

  it("throws when the normalized attributes have no recognized rarity", () => {
    const entry = sparseEntry();
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Unopened" },
    ]);
    expect(() => designKey(normalized, entry)).toThrow(/no recognized Rarity/);
  });
});

describe("designKey — rich distinctness", () => {
  it("gives two different rich names distinct ids", () => {
    const entry = richEntry();
    const sonic = designKey(
      normalizeAttributes([
        { trait_type: "Rarity", value: "Rare" },
        { trait_type: "game", value: "Sonic" },
      ]),
      entry,
    );
    const mario = designKey(
      normalizeAttributes([
        { trait_type: "Rarity", value: "Rare" },
        { trait_type: "game", value: "Mario" },
      ]),
      entry,
    );
    expect(sonic).not.toBe(mario);
  });

  it("is stable/deterministic for the same normalized attributes", () => {
    const entry = richEntry();
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Legendary" },
      { trait_type: "crime", value: "arson" },
      { trait_type: "name", value: "Ricky" },
    ]);
    const a = designKey(normalized, entry, "JBM: OHIO CITY #5");
    const b = designKey(normalized, entry, "JBM: OHIO CITY #5");
    expect(a).toBe(b);
  });

  it("prefers a name-like custom trait over a fallback display name", () => {
    const entry = richEntry();
    // `richTraitKeys` is `["game", "crime"]` — a "game" value is what
    // qualifies this design as rich at all; "name" is present alongside
    // it purely to test that `pickDesignName` prefers a name-like key
    // over both the "game" richTraitKeys value and the raw display name.
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "game", value: "Sonic" },
      { trait_type: "name", value: "Ricky" },
    ]);
    const id = designKey(normalized, entry, "JBM: OHIO CITY #7");
    expect(id).toContain("ricky");
    expect(id).not.toContain("jbm");
    expect(id).not.toContain("sonic");
  });

  it("two rich designs with the same name but different other custom traits now COLLAPSE to the same id (finding #3)", () => {
    // REWRITTEN: this used to assert the OPPOSITE — that a fingerprint of
    // every custom trait value kept these two designs distinct. That
    // fingerprint approach broke on `vibe-most-wanted`'s real data:
    // `crime` there is 51 DISTINCT FREE-FORM SENTENCES across 54 designs
    // (verified live), so folding it into a design's IDENTITY would
    // fragment what is really one character/design into many ids the
    // moment its flavor text so much as varies. Rich identity is the
    // picked NAME alone now — two rows sharing a name are, by this
    // collection's own reviewed convention, the SAME design.
    const entry = richEntry();
    const a = designKey(
      normalizeAttributes([
        { trait_type: "Rarity", value: "Common" },
        { trait_type: "name", value: "Ricky" },
        { trait_type: "crime", value: "arson" },
      ]),
      entry,
    );
    const b = designKey(
      normalizeAttributes([
        { trait_type: "Rarity", value: "Common" },
        { trait_type: "name", value: "Ricky" },
        { trait_type: "crime", value: "forgery" },
      ]),
      entry,
    );
    expect(a).toBe(b);
    expect(a).toBe("test-rich/ricky");
  });
});
