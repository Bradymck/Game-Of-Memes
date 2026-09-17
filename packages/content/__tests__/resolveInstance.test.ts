import { describe, expect, it } from "vitest";
import { resolveInstance } from "../src/instances/resolveInstance";
import { getCollectionEntry } from "../src/registry/index";
import { manifestToPublishedDesignLookup } from "../src/manifest";
import type { ContentManifest } from "../src/manifest";

const registryEntry = getCollectionEntry("based-kids")!;

function tokenUriJson(overrides: Record<string, unknown> = {}) {
  return {
    name: "Based Kids #42",
    image: "https://example.test/42.png",
    attributes: [{ trait_type: "Rarity", value: "Common" }],
    ...overrides,
  };
}

describe("resolveInstance", () => {
  it("resolves a valid instance with placeholder art and pending:true when nothing is published", () => {
    const result = resolveInstance({
      rawTokenUriJson: tokenUriJson(),
      contractAddress: registryEntry.contractAddress,
      chainId: 8453,
      tokenId: "42",
      registryEntry,
      contentVersion: "0.1.0",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.instance.definitionId).toBe("based-kids/common-generic");
    expect(result.instance.pending).toBe(true);
    expect(result.instance.instanceArt?.image).toBe("/placeholder.svg");
  });

  it("resolves the manifest's recorded source image URL and pending:undefined when the design is published", () => {
    const manifest: ContentManifest = {
      contentVersion: "0.1.0",
      collections: {},
      designs: {
        "based-kids/common-generic": {
          collectionSlug: "based-kids",
          sourceImageUrl: "https://published.example/art.png",
          pinned: false,
        },
      },
    };
    const result = resolveInstance({
      rawTokenUriJson: tokenUriJson(),
      contractAddress: registryEntry.contractAddress,
      chainId: 8453,
      tokenId: "42",
      registryEntry,
      contentVersion: "0.1.0",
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
      rawTokenUriJson: tokenUriJson({
        attributes: [
          { trait_type: "Rarity", value: "Common" },
          { trait_type: "Wear", value: "Field-Tested" },
          { trait_type: "Foil", value: "Prize" },
        ],
      }),
      contractAddress: registryEntry.contractAddress,
      chainId: 8453,
      tokenId: "42",
      registryEntry,
      contentVersion: "0.1.0",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.instance.wear).toBe("Field-Tested");
    expect(result.instance.foil).toBe(true);
  });

  it("Foil 'None' is not treated as foil:true", () => {
    const result = resolveInstance({
      rawTokenUriJson: tokenUriJson({
        attributes: [
          { trait_type: "Rarity", value: "Common" },
          { trait_type: "Foil", value: "None" },
        ],
      }),
      contractAddress: registryEntry.contractAddress,
      chainId: 8453,
      tokenId: "42",
      registryEntry,
      contentVersion: "0.1.0",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.instance.foil).toBeUndefined();
  });

  it("finding NEW-4: rejects an Unopened token with the specific UNOPENED code, not a generic no-rarity failure", () => {
    const result = resolveInstance({
      rawTokenUriJson: tokenUriJson({
        attributes: [{ trait_type: "Rarity", value: "Unopened" }],
      }),
      contractAddress: registryEntry.contractAddress,
      chainId: 8453,
      tokenId: "1",
      registryEntry,
      contentVersion: "0.1.0",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("UNOPENED");
  });

  it("a genuinely malformed/unrecognized Rarity (not Unopened) still fails, with the NO_RARITY code", () => {
    const result = resolveInstance({
      rawTokenUriJson: tokenUriJson({
        attributes: [{ trait_type: "Rarity", value: "Sparkly" }],
      }),
      contractAddress: registryEntry.contractAddress,
      chainId: 8453,
      tokenId: "1",
      registryEntry,
      contentVersion: "0.1.0",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("NO_RARITY");
  });

  it("fails gracefully on non-object tokenURI JSON", () => {
    const result = resolveInstance({
      rawTokenUriJson: "not an object",
      contractAddress: registryEntry.contractAddress,
      chainId: 8453,
      tokenId: "1",
      registryEntry,
      contentVersion: "0.1.0",
    });
    expect(result.ok).toBe(false);
  });
});

describe("resolveInstance — join index (finding NEW-1, BLOCKER)", () => {
  const richEntry = getCollectionEntry("mythic-y2kgames")!;

  function richManifest(): ContentManifest {
    return {
      contentVersion: "0.3.0",
      collections: {},
      designs: {
        "mythic-y2kgames/final-fantasy": {
          collectionSlug: "mythic-y2kgames",
          sourceImageUrl: "https://imagedelivery.net/ff/public",
          pinned: false,
        },
        "mythic-y2kgames/other": {
          collectionSlug: "mythic-y2kgames",
          sourceImageUrl: "https://imagedelivery.net/other/public",
          pinned: false,
        },
      },
      joinIndex: {
        "mythic-y2kgames": {
          imageIndex: {
            "https://imagedelivery.net/ff/public":
              "mythic-y2kgames/final-fantasy",
          },
          rangeIndex: [
            {
              start: 0,
              end: 499_999,
              definitionId: "mythic-y2kgames/final-fantasy",
            },
            {
              start: 500_000,
              end: 999_999,
              definitionId: "mythic-y2kgames/other",
            },
          ],
          rangeIndexValid: true,
          knownImageHosts: ["imagedelivery.net"],
        },
      },
    };
  }

  it("BLOCKER regression: a rich collection's live token (tokenURI carries no custom traits) resolves via image match, never the nonexistent sparse generic id `designKey` alone would have computed", () => {
    const result = resolveInstance({
      rawTokenUriJson: {
        name: "Mythic y2kGames #1",
        image: "https://imagedelivery.net/ff/public",
        attributes: [
          { trait_type: "Rarity", value: "Common" },
          { trait_type: "Randomness", value: 100 },
        ],
      },
      contractAddress: richEntry.contractAddress,
      chainId: 8453,
      tokenId: "1",
      registryEntry: richEntry,
      contentVersion: "0.3.0",
      manifest: manifestToPublishedDesignLookup(richManifest()),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Pre-fix, `designKey` on token-only attributes would have produced
    // "mythic-y2kgames/common-generic" — a definition that doesn't exist
    // in this rich collection's real generated content at all.
    expect(result.definitionId).toBe("mythic-y2kgames/final-fantasy");
    expect(result.definitionId).not.toContain("generic");
    expect(result.instance.pending).toBeUndefined();
    expect(result.pendingReason).toBeUndefined();
  });

  it("EVIDENCE-BASED DEVIATION: a conflicting Randomness-range match never overrides a confirmed image match (real 35-sample live testing found the range table 0/5 reliable on this exact collection)", () => {
    // Randomness 700_000 falls in the "other" range per `richManifest`,
    // but the image unambiguously points at "final-fantasy" — the image
    // must win outright, not trigger a pending/disagreement state. This
    // is the corrected behavior after running the original "both must
    // agree" recipe against real `mythic-y2kgames` data and finding 0 of
    // 5 samples where image and range agreed (see `resolveInstance.ts`'s
    // own header comment for the full writeup).
    const result = resolveInstance({
      rawTokenUriJson: {
        name: "Mythic y2kGames #3",
        image: "https://imagedelivery.net/ff/public", // -> final-fantasy
        attributes: [
          { trait_type: "Rarity", value: "Common" },
          { trait_type: "Randomness", value: 700_000 }, // -> "other" range
        ],
      },
      contractAddress: richEntry.contractAddress,
      chainId: 8453,
      tokenId: "3",
      registryEntry: richEntry,
      contentVersion: "0.3.0",
      manifest: manifestToPublishedDesignLookup(richManifest()),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.definitionId).toBe("mythic-y2kgames/final-fantasy");
    expect(result.pendingReason).toBeUndefined();
    expect(result.instance.pending).toBeUndefined();
  });

  it("no image match on a RICH collection is pending with NO_DESIGN_MATCH, never a fabricated sparse-generic id or an unverified range guess", () => {
    const result = resolveInstance({
      rawTokenUriJson: {
        name: "Mythic y2kGames #4",
        image: "https://imagedelivery.net/unknown-design/public",
        attributes: [
          { trait_type: "Rarity", value: "Common" },
          // Randomness would range-match "final-fantasy" per
          // `richManifest`, but that signal is deliberately not
          // consulted — see this suite's own header note.
          { trait_type: "Randomness", value: 100 },
        ],
      },
      contractAddress: richEntry.contractAddress,
      chainId: 8453,
      tokenId: "4",
      registryEntry: richEntry,
      contentVersion: "0.3.0",
      manifest: manifestToPublishedDesignLookup(richManifest()),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.pendingReason).toBe("NO_DESIGN_MATCH");
    expect(result.instance.pending).toBe(true);
    expect(result.definitionId).not.toContain("generic");
    expect(result.definitionId).not.toBe("mythic-y2kgames/final-fantasy");
  });

  it("a sparse collection with no image/range match falls back to its rarity-generic id ONLY once the image's host is verified against the collection's own known hosts", () => {
    const sparseEntry = getCollectionEntry("based-kids")!;
    const manifest: ContentManifest = {
      contentVersion: "0.3.0",
      collections: {},
      designs: {},
      joinIndex: {
        "based-kids": {
          imageIndex: {},
          rangeIndex: [],
          rangeIndexValid: false,
          knownImageHosts: ["imagedelivery.net"],
        },
      },
    };
    const lookup = manifestToPublishedDesignLookup(manifest);

    const verifiedHost = resolveInstance({
      rawTokenUriJson: {
        name: "Based Kids #9",
        image: "https://imagedelivery.net/some-unindexed-image/public",
        attributes: [{ trait_type: "Rarity", value: "Common" }],
      },
      contractAddress: sparseEntry.contractAddress,
      chainId: 8453,
      tokenId: "9",
      registryEntry: sparseEntry,
      contentVersion: "0.3.0",
      manifest: lookup,
    });
    expect(verifiedHost.ok).toBe(true);
    if (!verifiedHost.ok) return;
    expect(verifiedHost.definitionId).toBe("based-kids/common-generic");
    expect(verifiedHost.pendingReason).toBeUndefined();

    const unverifiedHost = resolveInstance({
      rawTokenUriJson: {
        name: "Based Kids #9",
        image: "https://attacker.example/fake.png",
        attributes: [{ trait_type: "Rarity", value: "Common" }],
      },
      contractAddress: sparseEntry.contractAddress,
      chainId: 8453,
      tokenId: "9",
      registryEntry: sparseEntry,
      contentVersion: "0.3.0",
      manifest: lookup,
    });
    expect(unverifiedHost.ok).toBe(true);
    if (!unverifiedHost.ok) return;
    expect(unverifiedHost.pendingReason).toBe("NO_DESIGN_MATCH");
  });
});
