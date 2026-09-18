import type { CardDefinition } from "@gom/engine";
import type { CollectionRegistryEntry } from "../registry/schema";
import { resolveInstance } from "../instances/resolveInstance";
import type { RawTokenMetadata } from "../instances/resolveInstance";
import { normalizeAttributes } from "../classifier/normalize";
import { classify } from "../classifier/classify";
import { canonicalizeImageUrl } from "../classifier/imageUrl";
import type { ContentManifest } from "../manifest";
import { manifestToPublishedDesignLookup } from "../manifest";
import type { RawSnapshot } from "./rawSnapshot";
import type { TokenSampleFile } from "./tokenSample";

/**
 * The ROUND-TRIP GATE (mandatory, permanent per the review findings):
 * replays `resolveInstance` — the SAME function real wallet resolution
 * uses — against real, committed, live tokenURI samples
 * (`raw/tokens/<slug>.json`, `pipeline/sampleTokens.ts`). Exported as a
 * pure function (no file I/O) so BOTH `__tests__/roundTrip.test.ts`
 * (vitest) and the top-level `pipeline/verify.ts` CLI script
 * (`content:verify`) run the identical check — a future content change
 * that breaks the join fails the BUILD, not just a manually-run test.
 *
 * REWRITTEN (finding #4(d), MAJOR): this used to require EVERY
 * non-allowlisted sample to resolve cleanly, with a hand-maintained
 * `knownAbsent` list as the only escape valve — a real, honest gap in
 * live coverage (the vendor's own image-rotation/re-cataloging lag, see
 * `instances/resolveInstance.ts`'s finding #4(b) doc comment) then forces
 * a choice between a permanently red gate or hand-listing every
 * currently-unresolved token one at a time, which conflates two very
 * different situations under one mechanism: "this specific design is
 * confirmed gone for good" (rare, worth naming) vs. "coverage is
 * naturally imperfect at the moment this snapshot was taken" (routine,
 * expected, not worth an ever-growing manually-curated list). Replaced
 * with a PER-COLLECTION MISS-RATE CEILING (`missRateCeiling`, default
 * 10%): a collection's non-allowlisted samples may miss up to that rate
 * before it's a hard issue. `knownAbsent` narrows to its own stated
 * purpose — "a small allowlist only for verified-retired designs with
 * the reason" — excluded from the ceiling's denominator entirely (an
 * accepted, permanent state, not a coverage statistic) and still
 * independently re-verified every run (a stale entry that unexpectedly
 * resolves cleanly is still a hard issue, exactly as before this
 * rewrite).
 */

export interface RoundTripIssue {
  collectionSlug: string;
  tokenId: string;
  message: string;
}

/** Finding #4(d): always populated (regardless of `ok`/`issues`) so a
 * caller (`content:verify`'s console output, `content:probe-live`,
 * `STATE.md`) can report real per-collection coverage numbers, not just
 * pass/fail. */
export interface RoundTripCollectionStats {
  collectionSlug: string;
  sampled: number;
  resolvedCleanly: number;
  missed: number;
  /** Samples excluded from `missRate`'s denominator because they're
   * listed in `knownAbsent` (verified-retired designs). */
  knownAbsentCount: number;
  /** `missed / (sampled - knownAbsentCount)`; `0` when that denominator
   * is `0` (every sample in this collection is known-absent). */
  missRate: number;
}

export interface RoundTripResult {
  ok: boolean;
  issues: RoundTripIssue[];
  checked: number;
  perCollection: RoundTripCollectionStats[];
}

/** A token explicitly acknowledged to have NO SAFE RESOLUTION, EVER —
 * per the round-trip gate's own hard rule, this can NEVER be used to
 * silently skip a sample; `verifyRoundTrip` still asserts each listed
 * entry really IS unresolved, so a stale whitelist entry (the design got
 * ingested since) is itself reported as an issue rather than masking a
 * real fix. Reserved for a VERIFIED-RETIRED design (confirmed gone for
 * good) — a routine, expected miss from the vendor's own cataloging lag
 * belongs in the miss-rate ceiling instead (finding #4(d)), never here. */
export interface KnownAbsentEntry {
  collectionSlug: string;
  tokenId: string;
  reason: string;
}

export interface VerifyRoundTripInput {
  tokenSampleFiles: readonly TokenSampleFile[];
  registry: readonly CollectionRegistryEntry[];
  manifest: ContentManifest;
  generatedBySlug: Record<string, CardDefinition[]>;
  rawSnapshots: Record<string, RawSnapshot>;
  contentVersion: string;
  knownAbsent?: readonly KnownAbsentEntry[];
  /** Finding #4(d): default 0.10 (10%) for any collection with no
   * `missRateCeilings` override below. */
  missRateCeiling?: number;
  /**
   * Per-collection override of `missRateCeiling` — documented,
   * reviewed, one entry per collection with a KNOWN, MEASURED reason the
   * default doesn't fit (never a blanket loosening). As of this fix,
   * exactly two: `mythic-y2kgames` and `vibe-most-wanted` both measured
   * ~50% live miss rates (see `STATE.md`'s "Live join coverage" section
   * for the full numbers and root cause — Wield's bulk all-metadata
   * catalog endpoint is measurably behind the designs its OWN live
   * per-token endpoint mints against, a vendor-side data-freshness gap
   * this package has no way to close from its own data). Set to 0.6 —
   * comfortable headroom above both measured baselines (46.7%/53.3%) so
   * a REAL regression (e.g. the image join breaking entirely, pushing
   * miss rate to 100%) still fails the gate, while the vendor's current,
   * externally-caused lag doesn't. Revisit downward once a future
   * re-ingest measurably narrows the gap (`content:probe-live` tracks
   * this over time).
   */
  missRateCeilings?: Readonly<Record<string, number>>;
}

const DEFAULT_MISS_RATE_CEILING = 0.1;

/**
 * The reviewed, shared per-collection ceiling overrides — one place, so
 * `pipeline/verify.ts` (`content:verify`) and `__tests__/
 * roundTrip.test.ts` (vitest) never drift apart, same posture as
 * `knownAbsentSamples.ts`'s `KNOWN_ABSENT_TOKEN_SAMPLES`. See
 * `VerifyRoundTripInput.missRateCeilings`'s own doc comment for the
 * measured numbers and root cause behind these two entries.
 */
export const MISS_RATE_CEILINGS: Readonly<Record<string, number>> = {
  "mythic-y2kgames": 0.6,
  "vibe-most-wanted": 0.6,
};

function keyOf(collectionSlug: string, tokenId: string): string {
  return `${collectionSlug}:${tokenId}`;
}

export function verifyRoundTrip(input: VerifyRoundTripInput): RoundTripResult {
  const issues: RoundTripIssue[] = [];
  const perCollection: RoundTripCollectionStats[] = [];
  let checked = 0;
  const defaultCeiling = input.missRateCeiling ?? DEFAULT_MISS_RATE_CEILING;

  const registryBySlug = new Map(
    input.registry.map((entry) => [entry.collectionSlug, entry]),
  );
  const lookup = manifestToPublishedDesignLookup(input.manifest);
  const definitionsById = new Map<string, CardDefinition>();
  for (const definitions of Object.values(input.generatedBySlug)) {
    for (const definition of definitions) {
      definitionsById.set(definition.id, definition);
    }
  }
  const knownAbsentByKey = new Map(
    (input.knownAbsent ?? []).map((entry) => [
      keyOf(entry.collectionSlug, entry.tokenId),
      entry,
    ]),
  );

  for (const file of input.tokenSampleFiles) {
    const registryEntry = registryBySlug.get(file.collectionSlug);
    if (!registryEntry) {
      issues.push({
        collectionSlug: file.collectionSlug,
        tokenId: "*",
        message: `no registry entry for collection "${file.collectionSlug}"`,
      });
      continue;
    }

    let resolvedCleanly = 0;
    let missed = 0;
    let knownAbsentCount = 0;

    for (const sample of file.samples) {
      checked++;
      const known = knownAbsentByKey.get(
        keyOf(file.collectionSlug, sample.tokenId),
      );

      const result = resolveInstance({
        rawTokenUriJson: sample.metadata,
        contractAddress: registryEntry.contractAddress,
        chainId: 8453,
        tokenId: sample.tokenId,
        registryEntry,
        contentVersion: input.contentVersion,
        manifest: lookup,
      });

      const resolvedCleanlySample =
        result.ok &&
        !result.pendingReason &&
        definitionsById.has(result.definitionId);

      if (known) {
        knownAbsentCount++;
        if (resolvedCleanlySample) {
          issues.push({
            collectionSlug: file.collectionSlug,
            tokenId: sample.tokenId,
            message: `listed as knownAbsent ("${known.reason}") but actually resolved cleanly to "${
              (result as { definitionId: string }).definitionId
            }" — remove this whitelist entry or investigate a regression`,
          });
        }
        continue;
      }

      if (!resolvedCleanlySample) {
        missed++;
        continue;
      }

      resolvedCleanly++;

      // Rich collections only: the resolved definition's name must match
      // the design the token's own image actually points to — a WRONG
      // resolution (not merely a missing one), always a hard issue
      // regardless of the miss-rate ceiling.
      if (registryEntry.richTraitKeys.length === 0 || !result.ok) continue;

      const raw = input.rawSnapshots[file.collectionSlug];
      const meta = sample.metadata as RawTokenMetadata;
      const rawImage =
        typeof meta.image === "string"
          ? meta.image
          : typeof meta.imageUrl === "string"
            ? meta.imageUrl
            : undefined;
      const canonicalImage = rawImage
        ? canonicalizeImageUrl(rawImage)
        : undefined;
      const rawDesign = raw?.samples.find(
        (s) =>
          s.imageUrl && canonicalizeImageUrl(s.imageUrl) === canonicalImage,
      );
      if (!rawDesign) {
        issues.push({
          collectionSlug: file.collectionSlug,
          tokenId: sample.tokenId,
          message:
            "rich collection token resolved cleanly but its image doesn't match any raw design row (cannot cross-check name)",
        });
        continue;
      }

      const expectedDefinition = definitionsById.get(result.definitionId)!;
      const normalized = normalizeAttributes([
        { trait_type: "Rarity", value: rawDesign.rarity },
        ...rawDesign.traits.map((t) => ({
          trait_type: t.key,
          value: t.value,
        })),
      ]);
      const independentlyClassified = classify(normalized, registryEntry, {
        displayName: rawDesign.name,
        image: rawDesign.imageUrl,
      });
      if (independentlyClassified.name !== expectedDefinition.name) {
        issues.push({
          collectionSlug: file.collectionSlug,
          tokenId: sample.tokenId,
          message: `resolved definition name "${expectedDefinition.name}" does not match the design its image points to ("${independentlyClassified.name}")`,
        });
      }
    }

    const denominator = file.samples.length - knownAbsentCount;
    const missRate = denominator > 0 ? missed / denominator : 0;
    perCollection.push({
      collectionSlug: file.collectionSlug,
      sampled: file.samples.length,
      resolvedCleanly,
      missed,
      knownAbsentCount,
      missRate,
    });

    const ceiling =
      input.missRateCeilings?.[file.collectionSlug] ?? defaultCeiling;
    if (missRate > ceiling) {
      issues.push({
        collectionSlug: file.collectionSlug,
        tokenId: "*",
        message: `miss rate ${(missRate * 100).toFixed(1)}% (${missed}/${denominator}) exceeds the ${(ceiling * 100).toFixed(0)}% ceiling`,
      });
    }
  }

  return { ok: issues.length === 0, issues, checked, perCollection };
}
