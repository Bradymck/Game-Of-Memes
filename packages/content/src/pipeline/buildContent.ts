import type { CardDefinition } from "@gom/engine";
import type { CollectionRegistryEntry } from "../registry/schema";
import { isClassifiable } from "../registry/policy";
import { normalizeAttributes } from "../classifier/normalize";
import { classify } from "../classifier/classify";
import { designKey } from "../classifier/designKey";
import { stableChecksum } from "../classifier/hash";
import type { ContentManifest } from "../manifest";
import type { RawSnapshot, RawTokenSample } from "./rawSnapshot";
import { stableStringify } from "./stableStringify";

/**
 * The pure core of `pipeline/build.ts` (the Node CLI script only reads
 * `raw/*.json` off disk, calls this, and writes `generated/*.json` +
 * `generated/manifest.json`). Kept in `src/` (typechecked, unit-testable,
 * exported from the package) specifically so this stage's determinism
 * requirement — "running the build twice on the same inputs yields
 * byte-identical output" — is a property this FUNCTION has, verifiable in
 * a plain vitest test with zero file I/O, rather than something only
 * provable by actually shelling out to the CLI script twice.
 *
 * For each classifiable registry entry with a raw snapshot: groups that
 * collection's raw token samples by design key, classifies ONE
 * representative sample per group (the lowest `tokenId`, for determinism —
 * "lowest" rather than "first in file order" so even a raw snapshot
 * written in a different sample order classifies identically), and
 * collects the resulting definitions (sorted by `id`) into
 * `generatedBySlug`. A registry entry with `isClassifiable(policy) ===
 * false`, or with no matching raw snapshot at all, contributes nothing
 * (not an error — `verify.ts`/`STATE.md` report coverage separately).
 */
export interface BuildContentInput {
  rawSnapshots: Record<string, RawSnapshot>;
  registry: readonly CollectionRegistryEntry[];
  contentVersion: string;
}

export interface BuildContentResult {
  generatedBySlug: Record<string, CardDefinition[]>;
  manifest: ContentManifest;
}

function groupSamplesByDesignKey(
  samples: readonly RawTokenSample[],
  registryEntry: CollectionRegistryEntry,
): Map<string, RawTokenSample[]> {
  const groups = new Map<string, RawTokenSample[]>();
  for (const sample of samples) {
    const normalized = normalizeAttributes(sample.attributes);
    if (!normalized.rarity) continue; // malformed sample — skip, don't crash the build
    const id = designKey(normalized, registryEntry, sample.name);
    const group = groups.get(id);
    if (group) group.push(sample);
    else groups.set(id, [sample]);
  }
  return groups;
}

/** Deterministic tokenId comparison: numeric when both sides parse as
 * integers (the common case), lexicographic otherwise — never relies on
 * array/object iteration order. */
function compareTokenIds(a: string, b: string): number {
  const numA = Number(a);
  const numB = Number(b);
  if (Number.isFinite(numA) && Number.isFinite(numB)) return numA - numB;
  return a.localeCompare(b);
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
    const raw = input.rawSnapshots[registryEntry.collectionSlug];
    if (!raw) continue;

    const groups = groupSamplesByDesignKey(raw.samples, registryEntry);
    const definitions: CardDefinition[] = [];

    for (const samples of groups.values()) {
      const representative = [...samples].sort((a, b) =>
        compareTokenIds(a.tokenId, b.tokenId),
      )[0]!;
      const normalized = normalizeAttributes(representative.attributes);
      const definition = classify(normalized, registryEntry, {
        displayName: representative.name,
        image: representative.image,
      });
      definitions.push(definition);
    }

    definitions.sort((a, b) => a.id.localeCompare(b.id));
    generatedBySlug[registryEntry.collectionSlug] = definitions;

    manifest.collections[registryEntry.collectionSlug] = {
      checksum: stableChecksum(stableStringify(definitions)),
      definitionCount: definitions.length,
      rawChecksum: stableChecksum(stableStringify(raw)),
    };

    for (const definition of definitions) {
      manifest.designs[definition.id] = {
        collectionSlug: registryEntry.collectionSlug,
        pinnedImage: definition.metadata.image,
      };
    }
  }

  return { generatedBySlug, manifest };
}
