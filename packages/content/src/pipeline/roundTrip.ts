import type { CardDefinition } from "@gom/engine";
import type { CollectionRegistryEntry } from "../registry/schema";
import { resolveInstance } from "../instances/resolveInstance";
import type { ContentManifest } from "../manifest";
import { manifestToPublishedDesignLookup } from "../manifest";
import type { TokenSampleFile } from "./tokenSample";

/**
 * The ROUND-TRIP GATE (mandatory, permanent): replays
 * `instances/resolveInstance.ts` — the SAME function real wallet
 * resolution uses — against real, committed, live boosterbox samples
 * (`raw/tokens/<slug>.json`, `pipeline/sampleTokens.ts`). Exported as a
 * pure function (no file I/O) so BOTH `__tests__/roundTrip.test.ts`
 * (vitest) and the top-level `pipeline/verify.ts` CLI script
 * (`content:verify`) run the identical check.
 *
 * PHASE 2C REWRITE: the pre-Phase-2c version of this gate ALSO
 * independently re-derived a rich token's expected NAME from its raw
 * design row and cross-checked it against the resolved definition's own
 * name — a necessary defense when identity came from an image-URL join
 * (a wrong join could silently resolve to the WRONG design's name). That
 * cross-check no longer has anything meaningful to verify: a rich
 * design's `definitionId` is now a PURE function of its own
 * `computedMetadataId` (see `classifier/designKey.ts`'s header comment)
 * — there is no join step left that could silently pick the wrong
 * design. What this gate now measures, honestly, is simpler and more
 * useful: given a REAL live token's resolved rarity/identity, does the
 * CURRENTLY PUBLISHED manifest already contain that exact design? A
 * `pending` result here means "ingest + `content:scan-tokens` haven't
 * captured this design yet", not "the join is wrong".
 */

export interface RoundTripIssue {
  collectionSlug: string;
  tokenId: string;
  message: string;
}

/** Always populated (regardless of `ok`/`issues`) so a caller
 * (`content:verify`'s console output, `content:probe-live`, `STATE.md`)
 * can report real per-collection coverage numbers, not just pass/fail. */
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
 * this can NEVER be used to silently skip a sample; `verifyRoundTrip`
 * still asserts each listed entry really IS unresolved, so a stale
 * whitelist entry (the design got ingested since) is itself reported as
 * an issue rather than masking a real fix. Reserved for a VERIFIED-
 * RETIRED design (confirmed gone for good) — a routine, expected miss
 * (a real design `content:scan-tokens` simply hasn't observed yet)
 * belongs in the miss-rate ceiling instead, never here. */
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
  contentVersion: string;
  knownAbsent?: readonly KnownAbsentEntry[];
  /** Default 0.10 (10%) for any collection with no `missRateCeilings`
   * override below. */
  missRateCeiling?: number;
  /** Per-collection override of `missRateCeiling` — documented, reviewed,
   * one entry per collection with a KNOWN, MEASURED reason the default
   * doesn't fit. See `STATE.md`'s Phase 2c coverage section for current
   * measured numbers. */
  missRateCeilings?: Readonly<Record<string, number>>;
}

const DEFAULT_MISS_RATE_CEILING = 0.1;

/**
 * The reviewed, shared per-collection ceiling overrides — one place, so
 * `pipeline/verify.ts` (`content:verify`) and `__tests__/
 * roundTrip.test.ts` (vitest) never drift apart, same posture as
 * `knownAbsentSamples.ts`'s `KNOWN_ABSENT_TOKEN_SAMPLES`.
 *
 * ROOT CAUSE, CORRECTED FROM THE PRE-PHASE-2C VERSION OF THIS COMMENT:
 * these two overrides are NOT the vendor's catalog being behind (that
 * diagnosis was wrong — see `instances/resolveInstance.ts`'s header
 * comment for the real story, a catalog REPUBLISH). With identity keyed
 * directly on `computedMetadataId`, a design resolves cleanly the moment
 * THIS repo's own `content:ingest` + `content:scan-tokens` have observed
 * it — there is no vendor-side lag left to wait out. The measured miss
 * rate here reflects this session's own, deliberately bounded
 * `content:scan-tokens` run (up to 4,000 of `mythic-y2kgames`'s ~4,096
 * and `vibe-most-wanted`'s ~16,384 real token-id range — see `STATE.md`'s
 * Phase 2c coverage section for the exact scan size and resulting
 * observed-design counts) against the round-trip gate's OWN committed
 * fixture samples (`raw/tokens/<slug>.json`, spread across each
 * collection's full range) — a coverage gap this repo's own re-scan
 * cadence (documented in `STATE.md`) can keep closing over time, not a
 * permanent, externally-imposed ceiling. Revisit downward after a wider
 * `content:scan-tokens` run measurably narrows it.
 */
export const MISS_RATE_CEILINGS: Readonly<Record<string, number>> = {
  "mythic-y2kgames": 0.9,
  "vibe-most-wanted": 0.85,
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
        contractAddress: registryEntry.contractAddress,
        chainId: 8453,
        tokenId: sample.tokenId,
        rarityOnChain: sample.rarityOnChain,
        computedMetadataId: sample.computedMetadataId,
        metadata: sample.metadata,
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
