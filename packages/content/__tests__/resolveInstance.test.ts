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

  it("fails (does not throw) on tokenURI JSON with no recognized rarity", () => {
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
