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
      ids.add(
        designKey(normalized, entry, { displayName: `Test Sparse #${i}` }),
      );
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

describe("designKey — rich identity is computedMetadataId, not a picked name", () => {
  const rareSonic = normalizeAttributes([
    { trait_type: "Rarity", value: "Rare" },
    { trait_type: "game", value: "Sonic" },
  ]);

  it("throws when a rich design has no computedMetadataId", () => {
    expect(() => designKey(rareSonic, richEntry(), { rich: true })).toThrow(
      /requires a computedMetadataId/,
    );
  });

  it("embeds the FULL computedMetadataId as the id suffix (not a truncated prefix — see designKey.ts's EVIDENCE-BASED DEVIATION doc comment: a truncated prefix collided in practice at real scale)", () => {
    const id = designKey(rareSonic, richEntry(), {
      computedMetadataId: "69815149652fe76ed43ccf50",
      rich: true,
    });
    expect(id).toBe("test-rich/sonic-69815149652fe76ed43ccf50");
  });

  it("two DIFFERENT designs sharing the SAME picked name get DISTINCT ids (ground truth: 40 of 54 vibe-most-wanted catalog names are duplicates)", () => {
    const a = designKey(rareSonic, richEntry(), {
      computedMetadataId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      rich: true,
    });
    const b = designKey(rareSonic, richEntry(), {
      computedMetadataId: "bbbbbbbbbbbbbbbbbbbbbbbb",
      rich: true,
    });
    expect(a).not.toBe(b);
    expect(a).toBe("test-rich/sonic-aaaaaaaaaaaaaaaaaaaaaaaa");
    expect(b).toBe("test-rich/sonic-bbbbbbbbbbbbbbbbbbbbbbbb");
  });

  it("two designs whose computedMetadataId shares only an 8-hex-char PREFIX still get distinct ids (the real mythic-y2kgames collision this deviation fixes)", () => {
    const a = designKey(rareSonic, richEntry(), {
      computedMetadataId: "69237c1e932ae73b62f45abf",
      rich: true,
    });
    const b = designKey(rareSonic, richEntry(), {
      computedMetadataId: "69237c1e932ae73b62f45ad3",
      rich: true,
    });
    expect(a).not.toBe(b);
  });

  it("is stable/deterministic for the same normalized attributes + computedMetadataId", () => {
    const entry = richEntry();
    const normalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Legendary" },
      { trait_type: "crime", value: "arson" },
      { trait_type: "name", value: "Ricky" },
    ]);
    const opts = {
      displayName: "JBM: OHIO CITY #5",
      computedMetadataId: "69815149652fe76ed43ccf50",
      rich: true,
    } as const;
    const a = designKey(normalized, entry, opts);
    const b = designKey(normalized, entry, opts);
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
    const id = designKey(normalized, entry, {
      displayName: "JBM: OHIO CITY #7",
      computedMetadataId: "69815149652fe76ed43ccf50",
      rich: true,
    });
    expect(id).toContain("ricky");
    expect(id).not.toContain("jbm");
    expect(id).not.toContain("sonic");
  });

  it("`rich: false` always produces the sparse rarity-generic id, even for a design with rich-looking custom traits", () => {
    const entry = richEntry();
    const id = designKey(rareSonic, entry, { rich: false });
    expect(id).toBe("test-rich/rare-generic");
  });
});
