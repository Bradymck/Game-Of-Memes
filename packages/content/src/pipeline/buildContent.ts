import type { CardDefinition } from "@gom/engine";
import type { CollectionRegistryEntry } from "../registry/schema";
import { isClassifiable } from "../registry/policy";
import type { RawAttribute } from "../classifier/normalize";
import { normalizeAttributes } from "../classifier/normalize";
import { classify } from "../classifier/classify";
import { designKey, isRichDesign } from "../classifier/designKey";
import { fnv1a32, stableChecksum, toHex32 } from "../classifier/hash";
import { canonicalizeImageUrl } from "../classifier/imageUrl";
import type { ContentManifest } from "../manifest";
import { buildCollectionJoinIndex } from "./joinIndex";
import type { RawSnapshot, RawDesignSample } from "./rawSnapshot";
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
 * collection's raw DESIGN samples by design key (in the common case, one
 * Wield all-metadata row already IS one design — this grouping is a
 * defensive collapse for the case where two raw rows compute the same
 * key, e.g. two sparse designs of the same rarity, or a duplicate row),
 * classifies ONE representative sample per group (the lowest `id`, for
 * determinism — "lowest" rather than "first in file order" so even a raw
 * snapshot written in a different sample order classifies identically),
 * and collects the resulting definitions (sorted by `id`) into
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

/**
 * Adapts a raw DESIGN sample (Wield all-metadata shape: `rarity` as its
 * own field, `traits: {key, value}[]`) into the synthetic
 * `{trait_type, value}[]` attribute list `classifier/normalize.ts`
 * already knows how to sanitize/split — reusing that module unchanged
 * rather than teaching it a second input shape. `Rarity` is synthesized
 * first so it lands in `normalize.ts`'s STANDARD_TRAIT_TYPES branch
 * exactly like every other rarity source in this package.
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
 * integers, lexicographic otherwise (Wield's real design `id` is a
 * 24-hex-char ObjectId string, which never parses as a finite number, so
 * this is effectively `localeCompare` on live data today — the numeric
 * branch stays for the on-chain-tokenId-shaped fixture/test data this
 * function also has to handle) — never relies on array/object iteration
 * order. */
function compareRawDesignIds(a: string, b: string): number {
  const numA = Number(a);
  const numB = Number(b);
  if (Number.isFinite(numA) && Number.isFinite(numB)) return numA - numB;
  return a.localeCompare(b);
}

/**
 * Finding #8 (MINOR, verified live): `stableStringify`'s OWN doc comment
 * says arrays are never reordered — "a caller that needs array order to
 * be insertion-independent ... must sort the array itself before calling
 * this" — and `raw.samples`'s order is exactly Wield's response order for
 * that particular ingest run, which is not guaranteed stable across
 * re-ingests of the SAME underlying designs (pagination/backend ordering
 * is an implementation detail of the vendor's API, not a content
 * property). `manifest.collections[slug].rawChecksum` used to hash the
 * raw snapshot object AS RECEIVED, so two ingests of the literal same set
 * of designs in a different array order produced two different
 * checksums — `verify.ts`/`diff.ts` (this checksum's only real
 * consumers) would then report "raw input changed" for a re-ingest that
 * changed nothing. Canonicalizes `samples`' order (by the same stable
 * `compareRawDesignIds` `groupSamplesByDesignKey` already uses for
 * determinism) before hashing — a pure, checksum-local reordering; the
 * ACTUAL `raw.samples` array `groupSamplesByDesignKey` consumes below is
 * untouched.
 */
function canonicalRawSnapshotForChecksum(raw: RawSnapshot): RawSnapshot {
  return {
    ...raw,
    samples: [...raw.samples].sort((a, b) => compareRawDesignIds(a.id, b.id)),
  };
}

/** A rich design's real-content fingerprint — what actually distinguishes
 * two designs beyond whatever name `classify.ts`'s `designKey` happened
 * to pick for them. Rarity is included because `registryEntry.
 * editionOverride` designs are otherwise indistinguishable from a shared
 * displayName alone. */
function sampleFingerprint(sample: RawDesignSample): string {
  const traits = [...sample.traits]
    .map((t) => `${t.key}=${t.value}`)
    .sort()
    .join(",");
  return `${sample.imageUrl ?? ""}|${traits}|${sample.rarity}`;
}

/**
 * Finding NEW-2: the id-collision disambiguation suffix used to be each
 * colliding sample's own vendor `id` (a Wield/MongoDB ObjectId) — stable
 * WITHIN one ingest, but ObjectIds are assigned at CREATION time on
 * Wield's side and are never guaranteed to survive a re-ingest (a design
 * edited/re-uploaded upstream, or Wield migrating storage, can rotate an
 * id that this package never controls) — real, on-chain saved decks
 * reference a `CardDefinition.id` by string, so a rotated vendor-id
 * suffix would silently invalidate every deck holding one of these cards.
 * Rebuilt to derive the suffix from STABLE DESIGN DATA this package
 * already treats as durable identity elsewhere: `tokenRange.start` (each
 * design's own slice of the fixed `0..999,999` on-chain weight space —
 * verified live to partition cleanly per collection, see
 * `joinIndex.ts`) is preferred, since it's assigned by the same on-chain
 * mint-weight mechanism `resolveInstance`'s join index already trusts,
 * not by Wield's storage layer. Falling back to a short hash of the
 * design's own canonical `imageUrl` covers the (unobserved on any of the
 * 7 real collections, but schema-legal) case of a design with no
 * `tokenRange` at all. Never the vendor `id` — see the HARD RULE this
 * finding names directly.
 */
function stableDesignSuffix(
  sample: RawDesignSample,
  ordinalInGroup: number,
): string {
  if (sample.tokenRange) return String(sample.tokenRange.start);
  if (sample.imageUrl) {
    return toHex32(fnv1a32(canonicalizeImageUrl(sample.imageUrl)));
  }
  // Last resort — no real Wield response has ever omitted BOTH fields;
  // documented rather than silently reused so a future truly-bare sample
  // doesn't collide across re-ingests without at least being visible in
  // the id itself.
  return `pos${ordinalInGroup}`;
}

interface DesignGroup {
  samples: RawDesignSample[];
  /** Set only when this group's key had to be disambiguated from another
   * design that computed the same NATURAL `designKey` — see
   * `groupSamplesByDesignKey`'s own doc comment (finding #4). */
  designIdSuffix?: string;
}

/**
 * Groups a collection's raw DESIGN samples by design key — in the common
 * case, one Wield all-metadata row already IS one design, and this is a
 * defensive collapse for the case where two raw rows compute the same
 * key (a true duplicate row, or two sparse designs of the same rarity,
 * which is the WHOLE POINT of sparse collapsing).
 *
 * REWRITTEN (finding #4, BLOCKER): a rich design's picked NAME
 * (`classifier/designKey.ts`'s `pickDesignName`) is not always unique per
 * REAL design — verified against `mythic-y2kgames`'s real data: all 40
 * designs are genuinely distinct (40 distinct `imageUrl`s), but they
 * share only 6 distinct `game` trait values (the collection's
 * `richTraitKeys` fallback name source, since it has no per-character
 * `name` trait), so naively keying by `designKey`'s output alone would
 * have silently collapsed 40 real designs down to 6 definitions — a
 * content-coverage bug, not a feature. Distinguished here from a
 * LEGITIMATE collapse (two rows describing the literal same design, or a
 * sparse design's intentional per-rarity collapse) by `sampleFingerprint`
 * (imageUrl + sorted traits + rarity): the FIRST sample (by `id`, for
 * determinism regardless of the raw snapshot's own array order) to
 * produce a given natural key keeps that clean key; every subsequent
 * sample computing the SAME natural key but a DIFFERENT fingerprint is a
 * real, different design that happened to share a name source, and gets
 * `designIdSuffix` set to its own stable raw `id` prefix so `classify()`
 * (via `ClassifyOptions.designIdSuffix`) gives it a distinct
 * `CardDefinition.id` instead of being dropped. A sparse design never
 * triggers this path (`isRichDesign` gates it) — sparse collapsing by
 * rarity alone stays exactly as intentional as before.
 */
function groupSamplesByDesignKey(
  samples: readonly RawDesignSample[],
  registryEntry: CollectionRegistryEntry,
): Map<string, DesignGroup> {
  const groups = new Map<string, DesignGroup>();
  // Fingerprint -> resolved key, scoped per natural key, so which
  // fingerprint "wins" the clean (unsuffixed) key never depends on the
  // raw snapshot's own array order.
  const resolvedKeysByNaturalKey = new Map<string, Map<string, string>>();

  const sorted = [...samples].sort((a, b) => compareRawDesignIds(a.id, b.id));

  for (const sample of sorted) {
    const normalized = normalizeAttributes(designSampleToAttributes(sample));
    if (!normalized.rarity) continue; // malformed sample — skip, don't crash the build
    const naturalKey = designKey(normalized, registryEntry, sample.name);

    let resolvedKey = naturalKey;
    let designIdSuffix: string | undefined;
    if (isRichDesign(normalized, registryEntry)) {
      const fingerprint = sampleFingerprint(sample);
      let byFingerprint = resolvedKeysByNaturalKey.get(naturalKey);
      if (!byFingerprint) {
        byFingerprint = new Map();
        resolvedKeysByNaturalKey.set(naturalKey, byFingerprint);
      }
      const existing = byFingerprint.get(fingerprint);
      if (existing) {
        resolvedKey = existing;
      } else if (byFingerprint.size === 0) {
        byFingerprint.set(fingerprint, naturalKey);
      } else {
        // Finding NEW-2: derived from stable design data (tokenRange /
        // imageUrl), never the vendor id — see `stableDesignSuffix`'s own
        // doc comment for why the vendor id was wrong.
        designIdSuffix = stableDesignSuffix(sample, byFingerprint.size);
        resolvedKey = `${naturalKey}-${designIdSuffix}`;
        byFingerprint.set(fingerprint, resolvedKey);
      }
    }

    const group = groups.get(resolvedKey);
    if (group) group.samples.push(sample);
    else groups.set(resolvedKey, { samples: [sample], designIdSuffix });
  }
  return groups;
}

export function buildContent(input: BuildContentInput): BuildContentResult {
  const generatedBySlug: Record<string, CardDefinition[]> = {};
  const manifest: ContentManifest = {
    contentVersion: input.contentVersion,
    collections: {},
    designs: {},
    joinIndex: {},
  };

  for (const registryEntry of input.registry) {
    if (!isClassifiable(registryEntry.policy)) continue;
    const raw = input.rawSnapshots[registryEntry.collectionSlug];
    if (!raw) continue;

    const groups = groupSamplesByDesignKey(raw.samples, registryEntry);
    const definitions: CardDefinition[] = [];
    // Finding NEW-1: every raw sample in every group, paired with the
    // FINAL id its group classified into — the join index's whole input.
    // A sparse group's many samples (one per collapsed rarity) all pair
    // with the same id here on purpose; see `joinIndex.ts`.
    const sampleDefinitionPairs: {
      sample: RawDesignSample;
      definitionId: string;
    }[] = [];

    for (const group of groups.values()) {
      const representative = [...group.samples].sort((a, b) =>
        compareRawDesignIds(a.id, b.id),
      )[0]!;
      const normalized = normalizeAttributes(
        designSampleToAttributes(representative),
      );
      const definition = classify(normalized, registryEntry, {
        displayName: representative.name,
        image: representative.imageUrl,
        designIdSuffix: group.designIdSuffix,
      });
      definitions.push(definition);
      for (const sample of group.samples) {
        sampleDefinitionPairs.push({ sample, definitionId: definition.id });
      }
    }

    definitions.sort((a, b) => a.id.localeCompare(b.id));
    generatedBySlug[registryEntry.collectionSlug] = definitions;

    manifest.collections[registryEntry.collectionSlug] = {
      checksum: stableChecksum(stableStringify(definitions)),
      definitionCount: definitions.length,
      rawChecksum: stableChecksum(
        stableStringify(canonicalRawSnapshotForChecksum(raw)),
      ),
    };

    manifest.joinIndex![registryEntry.collectionSlug] =
      buildCollectionJoinIndex(sampleDefinitionPairs);

    for (const definition of definitions) {
      manifest.designs[definition.id] = {
        collectionSlug: registryEntry.collectionSlug,
        // Not pinned — see `manifest.ts`'s `ManifestDesignEntrySchema` doc
        // comment (finding #6): this is the design's source `imageUrl`
        // recorded verbatim, never re-hosted by this content version.
        sourceImageUrl: definition.metadata.image,
        pinned: false,
        // Finding #4(b): recorded so `resolveInstance`'s guarded
        // Randomness-in-tokenRange fallback can check rarity agreement
        // without needing the full `CardDefinition`.
        rarity: definition.rarity,
      };
    }
  }

  return { generatedBySlug, manifest };
}
