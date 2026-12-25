import type { CardDefinition, Rarity } from "@gom/engine";
import type { CollectionRegistryEntry } from "../registry/schema";
import { isClassifiable } from "../registry/policy";
import { isExcludedDesign } from "../registry/exclusions";
import type { RawAttribute } from "../classifier/normalize";
import { normalizeAttributes } from "../classifier/normalize";
import { classify } from "../classifier/classify";
import { isRichDesign } from "../classifier/designKey";
import { stableChecksum } from "../classifier/hash";
import type { ContentManifest } from "../manifest";
import type { RawSnapshot, RawDesignSample } from "./rawSnapshot";
import { stableStringify } from "./stableStringify";

/**
 * The pure core of `pipeline/build.ts` (the Node CLI script only reads
 * `raw/*.json`/`raw/observed/*.json` off disk, calls this, and writes
 * `generated/*.json` + `generated/manifest.json`). Kept in `src/`
 * (typechecked, unit-testable, exported from the package) specifically so
 * this stage's determinism requirement — "running the build twice on the
 * same inputs yields byte-identical output" — is a property this
 * FUNCTION has, verifiable in a plain vitest test with zero file I/O.
 *
 * PHASE 2C: ingest = catalog + observed designs. The bulk `all-metadata`
 * catalog (`rawSnapshots`, `pipeline/ingest.ts`) only ever lists ACTIVE
 * designs — ground truth: the creators REPUBLISHED their card sets, so a
 * design a real, currently-held token still carries can be permanently
 * absent from that catalog (see `instances/resolveInstance.ts`'s header
 * comment). `content:scan-tokens` (`pipeline/scanTokens.ts`) observes
 * designs directly from real minted tokens (the vendor's per-token
 * resolved-metadata endpoint) and records every distinct
 * `computedMetadataId` it finds into `raw/observed/<slug>.json`
 * (`observedSnapshots` here) — a retired-but-still-held design becomes a
 * real, published `CardDefinition` this way, which no amount of
 * re-running `content:ingest` against the catalog alone could ever
 * achieve.
 *
 * Union rule: catalog ∪ observed, keyed by `id` (a rich design's own
 * `computedMetadataId` hex — the catalog's `metadata[].id` and a token's
 * `computedMetadataId` are confirmed the SAME ObjectId type for ACTIVE
 * designs, so they union exactly with no accidental duplicates); OBSERVED
 * wins on a conflicting `imageUrl`/`name` (an observed row reflects what
 * a real, currently-minted token actually carries — the more trustworthy
 * of the two for a design that exists in both places).
 *
 * Design GROUPING no longer needs fingerprint/collision-suffix logic at
 * all (removed — see `classifier/designKey.ts`'s header comment): a rich
 * design's identity is now its own `computedMetadataId`, so every raw
 * sample (after the union's own by-id dedup) IS its own definition,
 * unconditionally unique. Only a SPARSE design still intentionally
 * collapses many raw samples of the same rarity onto one shared
 * definition (unchanged from before).
 */
export interface BuildContentInput {
  rawSnapshots: Record<string, RawSnapshot>;
  /** Phase 2c: `raw/observed/<slug>.json` snapshots, one per collection
   * `content:scan-tokens` has been run against. Absent/missing entries
   * are fine — a collection with no observed snapshot yet (every sparse
   * collection; a rich collection before its first scan) builds from the
   * catalog alone, exactly as before this stage. */
  observedSnapshots?: Record<string, RawSnapshot>;
  registry: readonly CollectionRegistryEntry[];
  contentVersion: string;
}

export interface BuildContentResult {
  generatedBySlug: Record<string, CardDefinition[]>;
  manifest: ContentManifest;
}

/**
 * Adapts a raw DESIGN sample (Wield shape: `rarity` as its own field,
 * `traits: {key, value}[]`) into the synthetic `{trait_type, value}[]`
 * attribute list `classifier/normalize.ts` already knows how to
 * sanitize/split — reusing that module unchanged rather than teaching it
 * a second input shape.
 */
function designSampleToAttributes(sample: RawDesignSample): RawAttribute[] {
  const attributes: RawAttribute[] = [
    { trait_type: "Rarity", value: sample.rarity },
  ];
  for (const trait of sample.traits) {
    attributes.push({ trait_type: trait.key, value: trait.value });
  }
  return attributes;
}

/** Deterministic design-id comparison: numeric when both sides parse as
 * integers, lexicographic otherwise (a real design `id` is a 24-hex-char
 * ObjectId string, which never parses as a finite number, so this is
 * effectively `localeCompare` on live data today — the numeric branch
 * stays for on-chain-tokenId-shaped fixture/test data) — never relies on
 * array/object iteration order. */
function compareRawDesignIds(a: string, b: string): number {
  const numA = Number(a);
  const numB = Number(b);
  if (Number.isFinite(numA) && Number.isFinite(numB)) return numA - numB;
  return a.localeCompare(b);
}

/**
 * `stableStringify`'s OWN doc comment says arrays are never reordered —
 * and `raw.samples`'s order is exactly the vendor's response order for
 * that particular ingest/scan run, not guaranteed stable across re-runs
 * of the SAME underlying designs. Canonicalizes `samples`' order (by the
 * same stable `compareRawDesignIds` this file uses for determinism)
 * before hashing — a pure, checksum-local reordering; the ACTUAL
 * `raw.samples` array consumed for classification is untouched.
 */
function canonicalRawSnapshotForChecksum(raw: RawSnapshot): RawSnapshot {
  return {
    ...raw,
    samples: [...raw.samples].sort((a, b) => compareRawDesignIds(a.id, b.id)),
  };
}

const EMPTY_SNAPSHOT_SOURCE = "fixture" as const;

function emptySnapshot(entry: CollectionRegistryEntry): RawSnapshot {
  return {
    collectionSlug: entry.collectionSlug,
    contractAddress: entry.contractAddress,
    chainId: 8453,
    source: EMPTY_SNAPSHOT_SOURCE,
    samples: [],
  };
}

/**
 * Catalog ∪ observed, keyed by `id` — see this file's header comment for
 * why observed wins on a conflicting id and why this needs no collision
 * handling beyond a plain map overwrite (a rich design's `id` IS its
 * `computedMetadataId`; two different real designs never share one).
 */
function unionDesignSamples(
  catalogSamples: readonly RawDesignSample[],
  observedSamples: readonly RawDesignSample[],
): RawDesignSample[] {
  const byId = new Map<string, RawDesignSample>();
  for (const sample of catalogSamples) byId.set(sample.id, sample);
  for (const sample of observedSamples) byId.set(sample.id, sample);
  return [...byId.values()];
}

export function buildContent(input: BuildContentInput): BuildContentResult {
  const generatedBySlug: Record<string, CardDefinition[]> = {};
  const manifest: ContentManifest = {
    contentVersion: input.contentVersion,
    collections: {},
    designs: {},
  };

  for (const registryEntry of input.registry) {
    if (!isClassifiable(registryEntry.policy)) continue;
    const catalogRaw = input.rawSnapshots[registryEntry.collectionSlug];
    const observedRaw = input.observedSnapshots?.[registryEntry.collectionSlug];
    if (!catalogRaw && !observedRaw) continue;

    const samples = unionDesignSamples(
      catalogRaw?.samples ?? [],
      observedRaw?.samples ?? [],
    ).sort((a, b) => compareRawDesignIds(a.id, b.id));

    const definitions: CardDefinition[] = [];
    const sparseGroupsByRarity = new Map<Rarity, RawDesignSample[]>();
    // Defensive only: `designKey.ts` now embeds the FULL
    // `computedMetadataId` (never a truncated prefix — see that file's
    // own "EVIDENCE-BASED DEVIATION" doc comment for why a truncated
    // prefix collided in practice), so two DIFFERENT samples can never
    // legitimately produce the same rich id. `seenRichIds` turns a
    // violation of that invariant (a bug elsewhere, or a genuinely
    // duplicate raw row `unionDesignSamples` somehow let through) into a
    // loud build failure instead of a silent, undetected array
    // collision.
    const seenRichIds = new Set<string>();

    for (const sample of samples) {
      // Registry exclusion (`registry/exclusions.ts`) — dropped BEFORE
      // classification, never appears in `definitions`/`manifest.designs`
      // for this content version. Checked here (not just at ingest/scan
      // write-time) so it stays excluded even if an already-committed raw
      // snapshot somehow still carried it.
      if (
        isExcludedDesign(registryEntry.collectionSlug, sample.id, sample.traits)
      )
        continue;

      const normalized = normalizeAttributes(designSampleToAttributes(sample));
      if (!normalized.rarity) continue; // malformed sample — skip, don't crash the build

      if (isRichDesign(normalized, registryEntry)) {
        // Every rich sample is unconditionally its own definition —
        // identity is `sample.id` (the design's own, FULL
        // `computedMetadataId`), never a picked name, so no collision/
        // grouping logic is needed.
        const definition = classify(normalized, registryEntry, {
          displayName: sample.name,
          image: sample.imageUrl,
          computedMetadataId: sample.id,
          richOverride: true,
        });
        if (seenRichIds.has(definition.id)) {
          throw new Error(
            `buildContent: unexpected rich id collision "${definition.id}" in collection "${registryEntry.collectionSlug}" — two different raw samples produced the same full-computedMetadataId id`,
          );
        }
        seenRichIds.add(definition.id);
        definitions.push(definition);
        continue;
      }

      const group = sparseGroupsByRarity.get(normalized.rarity);
      if (group) group.push(sample);
      else sparseGroupsByRarity.set(normalized.rarity, [sample]);
    }

    for (const group of sparseGroupsByRarity.values()) {
      // Lowest id, for determinism regardless of array order — same
      // "pick a stable representative" rule the pre-Phase-2c grouping
      // used.
      const representative = [...group].sort((a, b) =>
        compareRawDesignIds(a.id, b.id),
      )[0]!;
      const normalized = normalizeAttributes(
        designSampleToAttributes(representative),
      );
      const definition = classify(normalized, registryEntry, {
        displayName: representative.name,
        image: representative.imageUrl,
        richOverride: false,
      });
      definitions.push(definition);
    }

    definitions.sort((a, b) => a.id.localeCompare(b.id));
    generatedBySlug[registryEntry.collectionSlug] = definitions;

    manifest.collections[registryEntry.collectionSlug] = {
      checksum: stableChecksum(stableStringify(definitions)),
      definitionCount: definitions.length,
      rawChecksum: stableChecksum(
        stableStringify(
          canonicalRawSnapshotForChecksum(
            catalogRaw ?? emptySnapshot(registryEntry),
          ),
        ),
      ),
      ...(observedRaw
        ? {
            observedChecksum: stableChecksum(
              stableStringify(canonicalRawSnapshotForChecksum(observedRaw)),
            ),
          }
        : {}),
    };

    for (const definition of definitions) {
      manifest.designs[definition.id] = {
        collectionSlug: registryEntry.collectionSlug,
        // Not pinned — see `manifest.ts`'s `ManifestDesignEntrySchema` doc
        // comment: this is the design's source `imageUrl` recorded
        // verbatim, never re-hosted by this content version.
        sourceImageUrl: definition.metadata.image,
        pinned: false,
        rarity: definition.rarity,
      };
    }
  }

  return { generatedBySlug, manifest };
}
