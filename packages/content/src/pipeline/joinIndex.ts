import { canonicalizeImageUrl, imageUrlHostname } from "../classifier/imageUrl";
import type { CollectionJoinIndex, JoinIndexRangeEntry } from "../manifest";
import type { RawDesignSample } from "./rawSnapshot";

/**
 * Finding NEW-1 (BLOCKER): builds one collection's join index from every
 * raw DESIGN sample `buildContent.ts` already grouped for classification,
 * paired with the `CardDefinition.id` its group ultimately classified
 * into. A sparse collection's many raw samples of the same rarity all
 * point at the SAME collapsed id here (exactly as intended — any of them
 * being the "real" match still resolves correctly); a rich collection's
 * samples are already 1:1 with their own definition id (or share one via
 * `buildContent.ts`'s own natural-collapse detection, which is likewise
 * intentional).
 */
export interface SampleDefinitionPair {
  sample: RawDesignSample;
  definitionId: string;
}

/**
 * Validates that `ranges`, sorted ascending by `start`, partitions the
 * fixed `0..999,999` on-chain weight space with no gaps or overlaps —
 * ground truth: every real collection's `tokenRange` entries are weights
 * over exactly this space. A collection failing this check (a future
 * vendor data change, a malformed re-ingest) must never have its range
 * index trusted for matching — `resolveInstance` falls back to
 * image-only matching instead (see `manifest.ts`'s `CollectionJoinIndex`
 * doc comment).
 */
const RANDOMNESS_SPACE_SIZE = 1_000_000;

function validatesFullPartition(
  sortedRanges: readonly JoinIndexRangeEntry[],
): boolean {
  if (sortedRanges.length === 0) return false;
  let expectedStart = 0;
  for (const range of sortedRanges) {
    if (range.end < range.start) return false;
    if (range.start !== expectedStart) return false;
    expectedStart = range.end + 1;
  }
  return expectedStart === RANDOMNESS_SPACE_SIZE;
}

export function buildCollectionJoinIndex(
  pairs: readonly SampleDefinitionPair[],
): CollectionJoinIndex {
  const imageIndex: Record<string, string> = {};
  const hosts = new Set<string>();
  const ranges: JoinIndexRangeEntry[] = [];

  for (const { sample, definitionId } of pairs) {
    if (sample.imageUrl) {
      const canonical = canonicalizeImageUrl(sample.imageUrl);
      // Last-write-wins: within one collection, two DIFFERENT definitions
      // never legitimately share a canonical image (verified against all
      // 7 real collections' raw data — every design's imageUrl is
      // unique); the only way two entries land on the same canonical
      // image here is many raw samples of one legitimately-collapsed
      // sparse rarity, which all resolve to the identical
      // `definitionId` anyway, so last-write-wins is a no-op for that
      // case.
      imageIndex[canonical] = definitionId;
      const host = imageUrlHostname(canonical);
      if (host) hosts.add(host);
    }
    if (sample.tokenRange) {
      ranges.push({
        start: sample.tokenRange.start,
        end: sample.tokenRange.end,
        definitionId,
      });
    }
  }

  ranges.sort((a, b) => a.start - b.start);

  return {
    imageIndex,
    rangeIndex: ranges,
    rangeIndexValid: validatesFullPartition(ranges),
    knownImageHosts: [...hosts].sort(),
  };
}
