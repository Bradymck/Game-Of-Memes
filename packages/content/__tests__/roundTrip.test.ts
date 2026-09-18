import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CardDefinition } from "@gom/engine";
import { COLLECTION_REGISTRY, isClassifiable } from "../src/registry/index";
import {
  ContentManifestSchema,
  manifestToPublishedDesignLookup,
} from "../src/manifest";
import { resolveInstance } from "../src/instances/resolveInstance";
import {
  TokenSampleFileSchema,
  type TokenSampleFile,
} from "../src/pipeline/tokenSample";
import { verifyRoundTrip, MISS_RATE_CEILINGS } from "../src/pipeline/roundTrip";
import { KNOWN_ABSENT_TOKEN_SAMPLES } from "../src/pipeline/knownAbsentSamples";

/**
 * ROUND-TRIP GATE (mandatory, permanent): for every REAL, committed,
 * live boosterbox sample (`raw/tokens/<slug>.json`, fetched by
 * `content:sample-tokens` from the vendor's per-token RESOLVED-design
 * endpoint), `resolveInstance` — the SAME function real wallet
 * resolution uses — must return a `definitionId` that actually EXISTS in
 * generated content and is not `pending`, within each collection's
 * miss-rate ceiling.
 *
 * PHASE 2C: this used to also assert "a rich sample never resolves to a
 * `-generic` id" as a direct regression test for the pre-fix image-join
 * bug — that assertion no longer says anything meaningful. A rich
 * design's id is a pure function of its own `computedMetadataId` now
 * (see `classifier/designKey.ts`'s header comment); there is no
 * generic-fallback failure mode left to regress into. What this gate
 * checks instead: every committed sample carries a real
 * `computedMetadataId` (confirming the fixtures actually exercise the
 * vendor-identity path, not the on-chain-tokenURI fallback), and
 * resolution against the currently published manifest stays within the
 * measured miss-rate ceiling.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const RAW_DIR = join(__dirname, "..", "raw");
const TOKENS_DIR = join(RAW_DIR, "tokens");
const GENERATED_DIR = join(__dirname, "..", "generated");
const CONTENT_VERSION = "0.5.0";

function loadTokenSampleFiles(): TokenSampleFile[] {
  if (!existsSync(TOKENS_DIR)) return [];
  return readdirSync(TOKENS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) =>
      TokenSampleFileSchema.parse(
        JSON.parse(readFileSync(join(TOKENS_DIR, f), "utf8")),
      ),
    );
}

function loadGeneratedBySlug(): Record<string, CardDefinition[]> {
  const bySlug: Record<string, CardDefinition[]> = {};
  for (const file of readdirSync(GENERATED_DIR)) {
    if (!file.endsWith(".json") || file === "manifest.json") continue;
    bySlug[file.replace(/\.json$/, "")] = JSON.parse(
      readFileSync(join(GENERATED_DIR, file), "utf8"),
    );
  }
  return bySlug;
}

describe("round-trip gate — resolveInstance against real committed live boosterbox samples", () => {
  const tokenSampleFiles = loadTokenSampleFiles();
  const manifest = ContentManifestSchema.parse(
    JSON.parse(readFileSync(join(GENERATED_DIR, "manifest.json"), "utf8")),
  );
  const generatedBySlug = loadGeneratedBySlug();

  it("has committed real token samples for every classifiable collection", () => {
    const classifiableSlugs = COLLECTION_REGISTRY.filter((e) =>
      isClassifiable(e.policy),
    ).map((e) => e.collectionSlug);
    const sampledSlugs = tokenSampleFiles.map((f) => f.collectionSlug).sort();
    expect(sampledSlugs).toEqual([...classifiableSlugs].sort());
    for (const file of tokenSampleFiles) {
      expect(file.samples.length).toBeGreaterThan(0);
    }
  });

  it("every rich collection's committed samples carry a real computedMetadataId (exercising the vendor-identity path, not the tokenURI fallback)", () => {
    const richSlugs = new Set(
      COLLECTION_REGISTRY.filter((e) => e.richTraitKeys.length > 0).map(
        (e) => e.collectionSlug,
      ),
    );
    for (const file of tokenSampleFiles) {
      if (!richSlugs.has(file.collectionSlug)) continue;
      for (const sample of file.samples) {
        expect(sample.computedMetadataId).toBeTruthy();
      }
    }
  });

  it("every committed real token sample stays within its collection's miss-rate ceiling", () => {
    const result = verifyRoundTrip({
      tokenSampleFiles,
      registry: COLLECTION_REGISTRY,
      manifest,
      generatedBySlug,
      contentVersion: CONTENT_VERSION,
      knownAbsent: KNOWN_ABSENT_TOKEN_SAMPLES,
      missRateCeilings: MISS_RATE_CEILINGS,
    });
    if (!result.ok) {
      console.error(JSON.stringify(result.issues, null, 2));
    }
    const expectedChecked = tokenSampleFiles.reduce(
      (sum, f) => sum + f.samples.length,
      0,
    );
    expect(result.checked).toBe(expectedChecked);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    for (const stats of result.perCollection) {
      const ceiling = MISS_RATE_CEILINGS[stats.collectionSlug] ?? 0.1;
      expect(stats.missRate).toBeLessThanOrEqual(ceiling);
    }
  });

  it("a rich sample's resolved id is a pure function of its own computedMetadataId — replaying the identical sample twice agrees", () => {
    const richSlugs = new Set(
      COLLECTION_REGISTRY.filter((e) => e.richTraitKeys.length > 0).map(
        (e) => e.collectionSlug,
      ),
    );
    const registryBySlug = new Map(
      COLLECTION_REGISTRY.map((e) => [e.collectionSlug, e]),
    );
    const lookup = manifestToPublishedDesignLookup(manifest);
    let checked = 0;

    for (const file of tokenSampleFiles) {
      if (!richSlugs.has(file.collectionSlug)) continue;
      const registryEntry = registryBySlug.get(file.collectionSlug)!;
      for (const sample of file.samples) {
        const input = {
          contractAddress: registryEntry.contractAddress,
          chainId: 8453 as const,
          tokenId: sample.tokenId,
          rarityOnChain: sample.rarityOnChain,
          computedMetadataId: sample.computedMetadataId,
          metadata: sample.metadata,
          registryEntry,
          contentVersion: CONTENT_VERSION,
          manifest: lookup,
        };
        const a = resolveInstance(input);
        const b = resolveInstance(input);
        expect(a).toEqual(b);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
