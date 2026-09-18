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
  RawSnapshotSchema,
  type RawSnapshot,
} from "../src/pipeline/rawSnapshot";
import {
  TokenSampleFileSchema,
  type TokenSampleFile,
} from "../src/pipeline/tokenSample";
import { verifyRoundTrip, MISS_RATE_CEILINGS } from "../src/pipeline/roundTrip";
import { KNOWN_ABSENT_TOKEN_SAMPLES } from "../src/pipeline/knownAbsentSamples";

/**
 * ROUND-TRIP GATE (mandatory, permanent): for every REAL, committed,
 * live tokenURI sample (`raw/tokens/<slug>.json`, fetched by
 * `content:sample-tokens` — see that script's own doc comment for why
 * candidate ids are spread across the collection rather than clustered
 * near 1), `resolveInstance` — the SAME function real wallet resolution
 * uses — must return a `definitionId` that actually EXISTS in generated
 * content and is not `pending`. This is the test that would have caught
 * finding NEW-1 directly: before that fix, every `mythic-y2kgames`/
 * `vibe-most-wanted` sample here resolved to a nonexistent
 * `"<slug>/<rarity>-generic"` id.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const RAW_DIR = join(__dirname, "..", "raw");
const TOKENS_DIR = join(RAW_DIR, "tokens");
const GENERATED_DIR = join(__dirname, "..", "generated");
const CONTENT_VERSION = "0.4.0";

function loadRawSnapshots(): Record<string, RawSnapshot> {
  const snapshots: Record<string, RawSnapshot> = {};
  for (const file of readdirSync(RAW_DIR)) {
    if (!file.endsWith(".json")) continue;
    snapshots[file.replace(/\.json$/, "")] = RawSnapshotSchema.parse(
      JSON.parse(readFileSync(join(RAW_DIR, file), "utf8")),
    );
  }
  return snapshots;
}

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

describe("round-trip gate — resolveInstance against real committed live token samples", () => {
  const tokenSampleFiles = loadTokenSampleFiles();
  const manifest = ContentManifestSchema.parse(
    JSON.parse(readFileSync(join(GENERATED_DIR, "manifest.json"), "utf8")),
  );
  const generatedBySlug = loadGeneratedBySlug();
  const rawSnapshots = loadRawSnapshots();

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

  it("every committed real token sample stays within its collection's miss-rate ceiling (finding #4(d))", () => {
    const result = verifyRoundTrip({
      tokenSampleFiles,
      registry: COLLECTION_REGISTRY,
      manifest,
      generatedBySlug,
      rawSnapshots,
      contentVersion: CONTENT_VERSION,
      knownAbsent: KNOWN_ABSENT_TOKEN_SAMPLES,
      missRateCeilings: MISS_RATE_CEILINGS,
    });
    if (!result.ok) {
      console.error(JSON.stringify(result.issues, null, 2));
    }
    // 5 sparse collections x 5 samples + 2 rich collections x 15 samples
    // (finding #4(c)'s widened sample counts).
    expect(result.checked).toBe(55);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    // Every SPARSE collection (a deterministic generic id needs no join
    // at all) resolves with zero misses — the ceiling override exists
    // ONLY for the two rich collections with a documented, measured
    // vendor-catalog lag (see `MISS_RATE_CEILINGS`'s own doc comment).
    for (const stats of result.perCollection) {
      if (MISS_RATE_CEILINGS[stats.collectionSlug] === undefined) {
        expect(stats.missRate).toBe(0);
      }
    }
  });

  it("BLOCKER regression (finding NEW-1): rich-collection samples (mythic-y2kgames, vibe-most-wanted) resolve to a real per-design id, never a generic fallback", () => {
    const richSlugs = new Set(
      COLLECTION_REGISTRY.filter((e) => e.richTraitKeys.length > 0).map(
        (e) => e.collectionSlug,
      ),
    );
    const richSamples = tokenSampleFiles.filter((f) =>
      richSlugs.has(f.collectionSlug),
    );
    expect(richSamples.length).toBeGreaterThan(0);

    const result = verifyRoundTrip({
      tokenSampleFiles: richSamples,
      registry: COLLECTION_REGISTRY,
      manifest,
      generatedBySlug,
      rawSnapshots,
      contentVersion: CONTENT_VERSION,
      knownAbsent: KNOWN_ABSENT_TOKEN_SAMPLES,
      missRateCeilings: MISS_RATE_CEILINGS,
    });
    expect(result.issues).toEqual([]);

    const lookup = manifestToPublishedDesignLookup(manifest);
    const registryBySlug = new Map(
      COLLECTION_REGISTRY.map((e) => [e.collectionSlug, e]),
    );
    let sawACleanResolution = false;
    for (const file of richSamples) {
      const registryEntry = registryBySlug.get(file.collectionSlug)!;
      for (const sample of file.samples) {
        const resolved = resolveInstance({
          rawTokenUriJson: sample.metadata,
          contractAddress: registryEntry.contractAddress,
          chainId: 8453,
          tokenId: sample.tokenId,
          registryEntry,
          contentVersion: CONTENT_VERSION,
          manifest: lookup,
        });
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) continue;
        // Pre-NEW-1-fix, EVERY one of these would have been
        // "<slug>/<rarity>-generic" — a nonexistent definition. Still
        // true today for EVERY outcome, including a pending sentinel
        // (`"<slug>/pending-no-design-match"`, never `-generic`) — a
        // rich collection never has a deterministic generic id to fall
        // back on, cleanly resolved or not (finding #4(b)).
        expect(resolved.definitionId).not.toMatch(/-generic$/);
        if (!resolved.pendingReason) sawACleanResolution = true;
      }
    }
    // Sanity: this test isn't vacuously true because every rich sample
    // ended up pending — at least some must have actually resolved via a
    // real image match.
    expect(sawACleanResolution).toBe(true);
  });
});
