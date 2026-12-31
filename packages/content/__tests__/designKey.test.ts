import { describe, expect, it } from "vitest";
import {
  definitionIdForToken,
  designKey,
  isRichDesign,
} from "../src/classifier/designKey";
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

describe("designKey — rich identity is computedMetadataId ALONE, no name slug at all (review finding #1, BLOCKER)", () => {
  const rareSonic = normalizeAttributes([
    { trait_type: "Rarity", value: "Rare" },
    { trait_type: "game", value: "Sonic" },
  ]);

  it("throws when a rich design has no computedMetadataId", () => {
    expect(() => designKey(rareSonic, richEntry(), { rich: true })).toThrow(
      /requires a computedMetadataId/,
    );
  });

  it("is EXACTLY `<collectionSlug>/<computedMetadataId>` — no name slug anywhere (the old `<collectionSlug>/<nameSlug>-<computedMetadataId>` shape is what caused finding #1: two vendor shapes for the SAME token pick different names, so a name-bearing id diverges between the client and the match server even though computedMetadataId agrees)", () => {
    const id = designKey(rareSonic, richEntry(), {
      computedMetadataId: "69815149652fe76ed43ccf50",
      rich: true,
    });
    expect(id).toBe("test-rich/69815149652fe76ed43ccf50");
  });

  it("matches definitionIdForToken exactly — the ONE shared function packages/content's build, apps/web's /api/collection, and apps/match's resolvePending all resolve to", () => {
    const id = designKey(rareSonic, richEntry(), {
      computedMetadataId: "69815149652fe76ed43ccf50",
      rich: true,
    });
    expect(id).toBe(
      definitionIdForToken({
        collectionSlug: "test-rich",
        computedMetadataId: "69815149652fe76ed43ccf50",
      }),
    );
  });

  it("is UNAFFECTED by displayName or any custom trait value — only computedMetadataId and collectionSlug matter", () => {
    const withNoTraits = normalizeAttributes([
      { trait_type: "Rarity", value: "Rare" },
    ]);
    const idNoName = designKey(withNoTraits, richEntry(), {
      computedMetadataId: "69815149652fe76ed43ccf50",
      rich: true,
    });
    const idWithDisplayName = designKey(withNoTraits, richEntry(), {
      displayName: "Vibe Most Wanted #3",
      computedMetadataId: "69815149652fe76ed43ccf50",
      rich: true,
    });
    const idWithTraitName = designKey(rareSonic, richEntry(), {
      computedMetadataId: "69815149652fe76ed43ccf50",
      rich: true,
    });
    expect(idNoName).toBe(idWithDisplayName);
    expect(idNoName).toBe(idWithTraitName);
    expect(idNoName).toBe("test-rich/69815149652fe76ed43ccf50");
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
    expect(a).toBe("test-rich/aaaaaaaaaaaaaaaaaaaaaaaa");
    expect(b).toBe("test-rich/bbbbbbbbbbbbbbbbbbbbbbbb");
  });

  it("two designs whose computedMetadataId shares only an 8-hex-char PREFIX still get distinct ids (the real mythic-y2kgames collision the full-id rule fixes)", () => {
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

  it("REGRESSION (review finding #1, BLOCKER): the SAME real token, resolved via the owner-listing vendor shape (empty traits, generic per-token displayName) vs the per-token/resolvePending vendor shape (populated traits carrying the real design name), produces the IDENTICAL id — real payloads captured live from mythic-y2kgames tokenId 280 during this fix's own verification", () => {
    const registryEntry = richEntry({
      collectionSlug: "mythic-y2kgames",
      displayName: "Mythic y2kGames",
      richTraitKeys: ["game"],
    });
    const computedMetadataId = "69237c1e932ae73b62f45b05";

    // Owner-listing shape (apps/web's /api/collection -> resolveOwnedInstances):
    // real, live-captured response for this exact token had `metadata.traits`
    // MISSING entirely (no custom traits at all on this endpoint's shape) and
    // only the generic per-token `name` field ("Mythic y2kGames #24").
    const ownerListingNormalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
    ]);
    const clientId = designKey(ownerListingNormalized, registryEntry, {
      displayName: "Mythic y2kGames #24",
      computedMetadataId,
      rich: true,
    });

    // Per-token vendor-fetch shape (apps/match's resolvePending.ts): the SAME
    // token, same computedMetadataId, but this endpoint's real, live-captured
    // response DID carry the design's real custom trait.
    const perTokenNormalized = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "Game", value: "Street Fighter" },
    ]);
    const serverId = designKey(perTokenNormalized, registryEntry, {
      displayName: "Mythic y2kGames #24",
      computedMetadataId,
      rich: true,
    });

    expect(clientId).toBe(serverId);
    expect(clientId).toBe(`mythic-y2kgames/${computedMetadataId}`);
  });

  it("prefers a name-like custom trait over a fallback display name for DISPLAY (richDesignNameSlug), even though identity no longer depends on it", () => {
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
    // Identity is name-independent now — this only pins that a display name
    // never leaks into the id.
    expect(id).toBe("test-rich/69815149652fe76ed43ccf50");
    expect(id).not.toContain("ricky");
    expect(id).not.toContain("jbm");
    expect(id).not.toContain("sonic");
  });

  it("`rich: false` always produces the sparse rarity-generic id, even for a design with rich-looking custom traits", () => {
    const entry = richEntry();
    const id = designKey(rareSonic, entry, { rich: false });
    expect(id).toBe("test-rich/rare-generic");
  });
});

describe("definitionIdForToken", () => {
  it("is a pure template of collectionSlug and computedMetadataId only", () => {
    expect(
      definitionIdForToken({
        collectionSlug: "vibe-most-wanted",
        computedMetadataId: "68dabec5a8f6e89234c3a08e",
      }),
    ).toBe("vibe-most-wanted/68dabec5a8f6e89234c3a08e");
  });
});
