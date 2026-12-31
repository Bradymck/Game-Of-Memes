import { describe, expect, it } from "vitest";
import { buildContent } from "../src/pipeline/buildContent";
import { COLLECTION_REGISTRY } from "../src/registry/index";
import type { RawSnapshot, RawDesignSample } from "../src/pipeline/rawSnapshot";

/**
 * MINOR regression (finding #8): `stableStringify` (used to compute
 * `manifest.collections[slug].rawChecksum`) explicitly does NOT reorder
 * arrays — its own doc comment says a caller needing array-order
 * insensitivity "must sort the array itself before calling this". Before
 * the fix, `buildContent` hashed `raw` (a `RawSnapshot`, `samples` in
 * WHATEVER order that particular ingest happened to receive them from
 * Wield) directly, so the SAME set of designs, re-ingested in a different
 * response order, produced a DIFFERENT `rawChecksum` — `verify.ts`/
 * `diff.ts`'s only real consumers of this field would then report "raw
 * input changed" for a re-ingest that changed nothing at all.
 */
describe("buildContent — finding #8: rawChecksum is order-insensitive", () => {
  const registryEntry = COLLECTION_REGISTRY.find(
    (e) => e.collectionSlug === "based-kids",
  )!;

  const sampleA: RawDesignSample = {
    id: "68f0b0c1a1b2c3d4e5f60001",
    name: "Based Kids #1",
    rarity: "Common",
    traits: [],
  };
  const sampleB: RawDesignSample = {
    id: "68f0b0c1a1b2c3d4e5f60002",
    name: "Based Kids #2",
    rarity: "Rare",
    traits: [],
  };

  function snapshotWithOrder(samples: RawDesignSample[]): RawSnapshot {
    return {
      collectionSlug: registryEntry.collectionSlug,
      contractAddress: registryEntry.contractAddress,
      chainId: 8453,
      source: "live",
      samples,
    };
  }

  it("the same set of raw designs in a different array order yields the same rawChecksum", () => {
    const forward = buildContent({
      rawSnapshots: {
        [registryEntry.collectionSlug]: snapshotWithOrder([sampleA, sampleB]),
      },
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0-test",
    });
    const reversed = buildContent({
      rawSnapshots: {
        [registryEntry.collectionSlug]: snapshotWithOrder([sampleB, sampleA]),
      },
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0-test",
    });

    const forwardEntry =
      forward.manifest.collections[registryEntry.collectionSlug]!;
    const reversedEntry =
      reversed.manifest.collections[registryEntry.collectionSlug]!;

    expect(forwardEntry.rawChecksum).toEqual(reversedEntry.rawChecksum);
    // Sanity: this isn't passing because nothing was hashed — a
    // genuinely different raw sample set must still change the checksum.
    const changed = buildContent({
      rawSnapshots: {
        [registryEntry.collectionSlug]: snapshotWithOrder([sampleA]),
      },
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0-test",
    });
    expect(
      changed.manifest.collections[registryEntry.collectionSlug]!.rawChecksum,
    ).not.toEqual(forwardEntry.rawChecksum);
  });

  it("classification output (generatedBySlug) is unaffected by raw sample order (already order-insensitive, unchanged by this fix)", () => {
    const forward = buildContent({
      rawSnapshots: {
        [registryEntry.collectionSlug]: snapshotWithOrder([sampleA, sampleB]),
      },
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0-test",
    });
    const reversed = buildContent({
      rawSnapshots: {
        [registryEntry.collectionSlug]: snapshotWithOrder([sampleB, sampleA]),
      },
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0-test",
    });

    expect(forward.generatedBySlug[registryEntry.collectionSlug]).toEqual(
      reversed.generatedBySlug[registryEntry.collectionSlug],
    );
  });
});
