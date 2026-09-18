import { describe, expect, it } from "vitest";
import { resolveInstance } from "../src/instances/resolveInstance";
import { getCollectionEntry } from "../src/registry/index";
import { manifestToPublishedDesignLookup } from "../src/manifest";
import type { ContentManifest } from "../src/manifest";
import type { ResolvedTokenMetadata } from "../src/instances/resolveInstance";

const sparseEntry = getCollectionEntry("based-kids")!;
const richEntry = getCollectionEntry("mythic-y2kgames")!;

function metadata(
  overrides: Partial<ResolvedTokenMetadata> = {},
): ResolvedTokenMetadata {
  return {
    name: "Based Kids #42",
    imageUrl: "https://example.test/42.png",
    traits: [],
    ...overrides,
  };
}

describe("resolveInstance — sparse collections (rarity-generic, no vendor identity needed)", () => {
  it("resolves a valid instance with placeholder art and pending:true when nothing is published", () => {
    const result = resolveInstance({
      contractAddress: sparseEntry.contractAddress,
      chainId: 8453,
      tokenId: "42",
      rarityOnChain: 1,
      metadata: metadata(),
      registryEntry: sparseEntry,
      contentVersion: "0.5.0",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.definitionId).toBe("based-kids/common-generic");
    expect(result.resolvedVia).toBe("sparse-generic");
    expect(result.instance.pending).toBe(true);
    expect(result.instance.instanceArt?.image).toBe("/placeholder.svg");
  });

  it("resolves the manifest's recorded source image URL and pending:undefined when the design is published", () => {
    const manifest: ContentManifest = {
      contentVersion: "0.5.0",
      collections: {},
      designs: {
        "based-kids/common-generic": {
          collectionSlug: "based-kids",
          sourceImageUrl: "https://published.example/art.png",
          pinned: false,
          rarity: "Common",
        },
      },
    };
    const result = resolveInstance({
      contractAddress: sparseEntry.contractAddress,
      chainId: 8453,
      tokenId: "42",
      rarityOnChain: 1,
      metadata: metadata(),
      registryEntry: sparseEntry,
      contentVersion: "0.5.0",
      manifest: manifestToPublishedDesignLookup(manifest),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.instance.pending).toBeUndefined();
    expect(result.instance.instanceArt?.image).toBe(
      "https://published.example/art.png",
    );
  });

  it("carries wear/foil through as cosmetic fields", () => {
    const result = resolveInstance({
      contractAddress: sparseEntry.contractAddress,
      chainId: 8453,
      tokenId: "42",
      rarityOnChain: 1,
      metadata: metadata({ wear: "Field-Tested", foil: "Prize" }),
      registryEntry: sparseEntry,
      contentVersion: "0.5.0",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.instance.wear).toBe("Field-Tested");
    expect(result.instance.foil).toBe(true);
  });

  it("Foil 'None' is not treated as foil:true", () => {
    const result = resolveInstance({
      contractAddress: sparseEntry.contractAddress,
      chainId: 8453,
      tokenId: "42",
      rarityOnChain: 1,
      metadata: metadata({ foil: "None" }),
      registryEntry: sparseEntry,
      contentVersion: "0.5.0",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.instance.foil).toBeUndefined();
  });

  it("rejects an on-chain rarity of 0 with the UNOPENED code", () => {
    const result = resolveInstance({
      contractAddress: sparseEntry.contractAddress,
      chainId: 8453,
      tokenId: "1",
      rarityOnChain: 0,
      metadata: metadata(),
      registryEntry: sparseEntry,
      contentVersion: "0.5.0",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("UNOPENED");
  });

  it("a genuinely malformed on-chain rarity (out of 1-5 range) fails with MALFORMED_METADATA", () => {
    const result = resolveInstance({
      contractAddress: sparseEntry.contractAddress,
      chainId: 8453,
      tokenId: "1",
      rarityOnChain: 9,
      metadata: metadata(),
      registryEntry: sparseEntry,
      contentVersion: "0.5.0",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("MALFORMED_METADATA");
  });

  it("a non-integer on-chain rarity fails with MALFORMED_METADATA", () => {
    const result = resolveInstance({
      contractAddress: sparseEntry.contractAddress,
      chainId: 8453,
      tokenId: "1",
      rarityOnChain: 1.5,
      metadata: metadata(),
      registryEntry: sparseEntry,
      contentVersion: "0.5.0",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("MALFORMED_METADATA");
  });
});

describe("resolveInstance — rich collections keyed by computedMetadataId (Phase 2c)", () => {
  function publishedRichManifest(): ContentManifest {
    return {
      contentVersion: "0.5.0",
      collections: {},
      designs: {
        "mythic-y2kgames/final-fantasy-69815149652fe76ed43ccf50": {
          collectionSlug: "mythic-y2kgames",
          sourceImageUrl: "https://imagedelivery.net/ff/public",
          pinned: false,
          rarity: "Common",
        },
      },
    };
  }

  it("a rich token with a computedMetadataId resolves DIRECTLY to `<slug>/<nameSlug>-<computedMetadataId>` — no image/range lookup involved at all", () => {
    const result = resolveInstance({
      contractAddress: richEntry.contractAddress,
      chainId: 8453,
      tokenId: "1",
      rarityOnChain: 1,
      computedMetadataId: "69815149652fe76ed43ccf50",
      metadata: metadata({
        name: "Mythic y2kGames #1",
        traits: [{ key: "Game", value: "Final Fantasy" }],
      }),
      registryEntry: richEntry,
      contentVersion: "0.5.0",
      manifest: manifestToPublishedDesignLookup(publishedRichManifest()),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.definitionId).toBe(
      "mythic-y2kgames/final-fantasy-69815149652fe76ed43ccf50",
    );
    expect(result.resolvedVia).toBe("vendor");
    expect(result.instance.pending).toBeUndefined();
    expect(result.pendingReason).toBeUndefined();
  });

  it("the SAME computedMetadataId always resolves to the SAME id regardless of a stale/incomplete published manifest — never falls back to a fabricated sparse-generic id", () => {
    const result = resolveInstance({
      contractAddress: richEntry.contractAddress,
      chainId: 8453,
      tokenId: "2",
      rarityOnChain: 1,
      computedMetadataId: "000000000000000000000001",
      metadata: metadata({
        name: "Mythic y2kGames #2",
        traits: [{ key: "Game", value: "Tekken" }],
      }),
      registryEntry: richEntry,
      contentVersion: "0.5.0",
      manifest: manifestToPublishedDesignLookup(publishedRichManifest()),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.definitionId).toBe(
      "mythic-y2kgames/tekken-000000000000000000000001",
    );
    expect(result.definitionId).not.toContain("generic");
    // Not in `publishedRichManifest()` — correctly pending, but the id
    // itself is fully, deterministically resolved (no NO_METADATA here).
    expect(result.instance.pending).toBe(true);
    expect(result.pendingReason).toBeUndefined();
  });

  it("a rich collection token with EMPTY traits (the vendor hasn't backfilled this design's custom traits yet) still resolves as a Creature-kind design keyed by its own computedMetadataId — never demoted to sparse", () => {
    const result = resolveInstance({
      contractAddress: richEntry.contractAddress,
      chainId: 8453,
      tokenId: "3",
      rarityOnChain: 1,
      computedMetadataId: "111111111111111111111111",
      metadata: metadata({ name: "Mythic y2kGames #3", traits: [] }),
      registryEntry: richEntry,
      contentVersion: "0.5.0",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.definitionId).not.toBe("mythic-y2kgames/common-generic");
    expect(result.definitionId).toContain("11111111");
    expect(result.instance.pending).toBe(true);
  });

  it("a rich collection token with NO computedMetadataId at all (the on-chain-tokenURI fallback) resolves pending with NO_METADATA — there is no safe way to name the design", () => {
    const result = resolveInstance({
      contractAddress: richEntry.contractAddress,
      chainId: 8453,
      tokenId: "4",
      rarityOnChain: 1,
      computedMetadataId: undefined,
      metadata: metadata({ name: "Mythic y2kGames #4", traits: [] }),
      registryEntry: richEntry,
      contentVersion: "0.5.0",
      manifest: manifestToPublishedDesignLookup(publishedRichManifest()),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.pendingReason).toBe("NO_METADATA");
    expect(result.instance.pending).toBe(true);
    expect(result.resolvedVia).toBeUndefined();
  });

  it("a sparse collection token from the on-chain-tokenURI fallback (no computedMetadataId) still resolves cleanly via rarity alone", () => {
    const result = resolveInstance({
      contractAddress: sparseEntry.contractAddress,
      chainId: 8453,
      tokenId: "9",
      rarityOnChain: 1,
      computedMetadataId: undefined,
      metadata: metadata({ traits: [] }),
      registryEntry: sparseEntry,
      contentVersion: "0.5.0",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.definitionId).toBe("based-kids/common-generic");
    expect(result.resolvedVia).toBe("sparse-generic");
    expect(result.pendingReason).toBeUndefined();
  });
});
