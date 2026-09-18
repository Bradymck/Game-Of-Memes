import { z } from "zod";
import { RaritySchema } from "./schema";
import type { Rarity } from "@gom/engine";

/**
 * The published content snapshot's manifest shape (`generated/manifest.json`,
 * written by `pipeline/build.ts`). One manifest describes ONE immutable
 * `contentVersion` — per the plan's "content pipeline" and "art pinning"
 * rules: a design's art source and a wallet's `pending` status are both
 * read relative to whichever manifest is currently published, never
 * relative to the live/raw ingest data.
 *
 * `designs` is keyed by `definitionId` (the classifier's design key,
 * `"<collectionSlug>/<designSlug>"`) — the ONE place `instances/
 * resolveInstance.ts` looks up "is this design published, and if so what
 * image source does it have".
 */
export const ManifestDesignEntrySchema = z.object({
  collectionSlug: z.string().min(1),
  /**
   * The design's own `imageUrl` from Wield's all-metadata response,
   * recorded verbatim.
   *
   * REWRITTEN (finding #6): this field used to be called `pinnedImage`
   * and its own doc comment claimed the plan's "Art" rule ("the game
   * renders only images pinned into a published content snapshot") was
   * already satisfied — false. Recording a URL string is not pinning:
   * nothing here re-hosts the bytes, and the field's own name implied a
   * durability guarantee (the image survives the THIRD PARTY going down,
   * changing the file, or rate-limiting the game's traffic) this package
   * does not provide. Renamed to `sourceImageUrl` plus an explicit
   * `pinned: false` so no caller can read this field and reasonably
   * conclude the art is actually pinned. The real plan, honestly stated:
   * stage 2b serves every card image through a same-origin proxy
   * restricted to exactly the URLs recorded here (so a third-party host
   * is never embedded directly in a page an opponent's browser loads,
   * which is the actual security property the plan's "Art" rule cares
   * about — no live third-party URL reaches an opponent's client); true
   * asset re-hosting/pinning (downloading the bytes into this project's
   * own storage) is Phase 6's job, tracked in `STATE.md`, not done here.
   * `pinned` stays a literal `false` on every entry until that phase
   * lands — a per-entry boolean rather than a single manifest-wide flag
   * so a future partial-repin rollout has somewhere to record progress
   * without a schema change.
   */
  sourceImageUrl: z.string().min(1),
  pinned: z.boolean(),
  /** Finding #4(b): this design's own classified rarity, recorded so
   * `resolveInstance`'s guarded Randomness-in-tokenRange fallback can
   * check "does the range-selected design's rarity agree with the live
   * token's own on-chain Rarity" WITHOUT needing the full `CardDefinition`
   * object (`PublishedDesignLookup` is deliberately narrower than that —
   * see its own doc comment) — just this one field. */
  rarity: RaritySchema,
});

export const CollectionManifestEntrySchema = z.object({
  /** Stable content-based checksum of this collection's generated
   * definitions (`classifier/hash.ts`'s `fnv1aHex`over the canonical
   * serialization) — changes iff the generated output for this collection
   * changes, independent of raw-input churn that classifies identically. */
  checksum: z.string().min(1),
  definitionCount: z.number().int().nonnegative(),
  /** Checksum of the RAW snapshot this collection's definitions were built
   * from (`raw/<slug>.json`) — lets `verify.ts`/`diff.ts` tell "raw input
   * changed but classified the same" apart from "raw input unchanged". */
  rawChecksum: z.string().min(1),
});

/**
 * Finding NEW-1's join index: one entry per raw `tokenRange` interval
 * `[start, end]` (both inclusive, over the fixed `0..999,999` on-chain
 * weight space every real collection's ranges live in) mapped to the
 * `CardDefinition.id` that design collapsed/classified into.
 * `manifestToPublishedDesignLookup`'s `matchByRandomness` binary-searches
 * a collection's sorted `rangeIndex` for the interval containing a live
 * token's `Randomness` value.
 *
 * NOT CONSULTED by `resolveInstance`'s live resolution path — see that
 * file's own header comment for the live-data evidence (0 of 5 real
 * `mythic-y2kgames` samples agreed with the image match, despite a
 * verifiably gap/overlap-free partition) that a token's own `Randomness`
 * does not actually index into this table the way the original fix
 * recipe assumed. Still built and validated here — cheap, harmless, and
 * useful for a future manual-review tool — but `imageIndex` below is the
 * only signal `resolveInstance` trusts.
 */
export const JoinIndexRangeEntrySchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  definitionId: z.string().min(1),
});

/**
 * Finding NEW-1 (BLOCKER): a live tokenURI's attributes never carry a
 * rich collection's custom traits (only the six standard attributes), so
 * recomputing `designKey` from a token's own attributes alone can never
 * reach a rich design's real id — it always falls through to the sparse
 * `"<slug>/<rarity>-generic"` shape, which usually doesn't even exist for
 * a rich collection. This join index, built ONCE at `content:build` time
 * from the same raw DESIGN samples `buildContent` already classifies,
 * gives `resolveInstance` a way to map a live token back to its real
 * design from data every real VibeMarket tokenURI DOES carry: its own
 * `image` (byte-identical to the design's own `imageUrl`, once
 * canonicalized — see `classifier/imageUrl.ts`).
 *
 * `rangeIndexValid` records whether this collection's `tokenRange`
 * entries were verified, at build time, to PARTITION the full
 * `0..999,999` space with no gaps or overlaps (true for all 7 real
 * collections as of this fix) — structural validation only; see
 * `JoinIndexRangeEntrySchema`'s own doc comment for why this table isn't
 * actually consulted for live resolution despite partitioning cleanly.
 *
 * `knownImageHosts` is the set of hostnames observed across this
 * collection's own real design images (canonicalized) — used to verify
 * "the image belongs to this collection" before trusting the sparse
 * generic-id fallback for a design neither index matched at all,
 * defending against a malformed/hostile tokenURI response whose image
 * doesn't even look like it came from this collection's real vendor host.
 */
export const CollectionJoinIndexSchema = z.object({
  /** Canonicalized image URL (`classifier/imageUrl.ts`'s
   * `canonicalizeImageUrl`) -> `CardDefinition.id`. */
  imageIndex: z.record(z.string(), z.string()),
  /** Sorted ascending by `start`. */
  rangeIndex: z.array(JoinIndexRangeEntrySchema),
  rangeIndexValid: z.boolean(),
  knownImageHosts: z.array(z.string()),
});

export const ContentManifestSchema = z.object({
  contentVersion: z.string().min(1),
  /** Set by `pipeline/publish.ts` (the one place a timestamp is allowed
   * per the determinism rule — `pipeline/build.ts` itself never reads the
   * clock). Absent on a `build`-only (unpublished) manifest. */
  publishedAt: z.string().optional(),
  collections: z.record(z.string(), CollectionManifestEntrySchema),
  designs: z.record(z.string(), ManifestDesignEntrySchema),
  /**
   * Per-collection join index (finding NEW-1). Optional so a hand-built
   * `ContentManifest` fixture (existing tests, a caller constructing one
   * without going through `buildContent`) still type-checks and behaves
   * sensibly — `manifestToPublishedDesignLookup` treats a missing
   * collection entry here as "no join-index data recorded yet" (permissive
   * fallback), never a crash. Every REAL manifest `pipeline/build.ts`
   * writes populates this for every classifiable collection with a raw
   * snapshot, unconditionally (not gated on `content:publish`).
   */
  joinIndex: z.record(z.string(), CollectionJoinIndexSchema).optional(),
});

export type ManifestDesignEntry = z.infer<typeof ManifestDesignEntrySchema>;
export type CollectionManifestEntry = z.infer<
  typeof CollectionManifestEntrySchema
>;
export type JoinIndexRangeEntry = z.infer<typeof JoinIndexRangeEntrySchema>;
export type CollectionJoinIndex = z.infer<typeof CollectionJoinIndexSchema>;
export type ContentManifest = z.infer<typeof ContentManifestSchema>;

export function parseContentManifest(data: unknown): ContentManifest {
  return ContentManifestSchema.parse(data);
}

/** Binary search over a `rangeIndex` already sorted ascending by `start`
 * (`buildCollectionJoinIndex` guarantees this) — the intervals never
 * overlap when `rangeIndexValid` is true, so at most one entry can ever
 * contain a given `randomness` value. Callers MUST check
 * `rangeIndexValid` first; this function doesn't (it has no way to tell
 * "no match" apart from "invalid index, don't trust any match" on its
 * own). */
export function findRangeMatch(
  rangeIndex: readonly JoinIndexRangeEntry[],
  randomness: number,
): string | undefined {
  let lo = 0;
  let hi = rangeIndex.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const entry = rangeIndex[mid]!;
    if (randomness < entry.start) hi = mid - 1;
    else if (randomness > entry.end) lo = mid + 1;
    else return entry.definitionId;
  }
  return undefined;
}

/**
 * The read-only view `instances/resolveInstance.ts` needs of "what's
 * published" — deliberately narrower than the full `ContentManifest` type
 * so a test can hand it a two-line fake instead of a whole manifest
 * object. `manifestToPublishedDesignLookup` below adapts a real
 * `ContentManifest` to this shape; nothing stops a caller from
 * implementing it directly (e.g. an empty-manifest fake for "everything is
 * pending").
 */
export interface PublishedDesignLookup {
  has(definitionId: string): boolean;
  /** The design's recorded source image URL — NOT a guarantee the bytes
   * are pinned anywhere this package controls; see
   * `ManifestDesignEntrySchema`'s own doc comment. A caller that renders
   * this to a client must go through a same-origin proxy restricted to
   * exactly the URLs this lookup returns, never embed it directly. */
  getSourceImageUrl(definitionId: string): string | undefined;
  /** Finding #4(b): this design's own classified rarity — see
   * `ManifestDesignEntrySchema`'s `rarity` field doc comment.
   * `undefined` for an id absent from the manifest. */
  getRarity(definitionId: string): Rarity | undefined;
  /**
   * Finding NEW-1: `resolveInstance`'s PRIMARY way to map a live token to
   * its design — `canonicalImageUrl` must already be canonicalized
   * (`classifier/imageUrl.ts`). `undefined` when no design in this
   * collection's join index has this exact image.
   */
  matchByImage(
    collectionSlug: string,
    canonicalImageUrl: string,
  ): string | undefined;
  /** The other half of the join index — a live token's `Randomness`
   * value against this collection's `tokenRange` intervals. Returns
   * `undefined` both for "no interval contains this value" AND for "this
   * collection's range index isn't trusted" (`isRangeIndexTrusted` is
   * `false`) — a caller that needs to tell those two apart checks
   * `isRangeIndexTrusted` separately. */
  matchByRandomness(
    collectionSlug: string,
    randomness: number,
  ): string | undefined;
  /** Whether this collection's `tokenRange` data was verified, at build
   * time, to partition `0..999,999` with no gaps/overlaps — see
   * `CollectionJoinIndexSchema`'s own doc comment. */
  isRangeIndexTrusted(collectionSlug: string): boolean;
  /**
   * Whether `host` matches a hostname observed among this collection's
   * OWN real design images — gates `resolveInstance`'s sparse
   * generic-id fallback (finding NEW-1's "still verify the image belongs
   * to that collection"). Deliberately PERMISSIVE (`true`) when this
   * collection has no recorded host data at all yet: pre-`content:build`
   * bootstrap, or a hand-built manifest fixture that never populated
   * `joinIndex` — there is nothing to verify AGAINST yet, and failing
   * closed here would regress the pre-existing "everything is pending but
   * still gets a plausible generic id" default a caller resolving
   * instances before any real content exists already relied on. Once a
   * collection's join index IS populated (every real `content:build` run
   * populates it for every classifiable collection), this fails CLOSED —
   * an image from an unrecognized host cannot ride the sparse fallback.
   */
  isKnownImageHost(collectionSlug: string, host: string): boolean;
}

export function manifestToPublishedDesignLookup(
  manifest: ContentManifest,
): PublishedDesignLookup {
  const joinIndex = manifest.joinIndex ?? {};
  return {
    has: (definitionId) => definitionId in manifest.designs,
    getSourceImageUrl: (definitionId) =>
      manifest.designs[definitionId]?.sourceImageUrl,
    getRarity: (definitionId) => manifest.designs[definitionId]?.rarity,
    matchByImage: (collectionSlug, canonicalImageUrl) =>
      joinIndex[collectionSlug]?.imageIndex[canonicalImageUrl],
    matchByRandomness: (collectionSlug, randomness) => {
      const index = joinIndex[collectionSlug];
      if (!index || !index.rangeIndexValid) return undefined;
      return findRangeMatch(index.rangeIndex, randomness);
    },
    isRangeIndexTrusted: (collectionSlug) =>
      joinIndex[collectionSlug]?.rangeIndexValid ?? false,
    isKnownImageHost: (collectionSlug, host) => {
      const index = joinIndex[collectionSlug];
      if (!index || index.knownImageHosts.length === 0) return true;
      return index.knownImageHosts.includes(host);
    },
  };
}

/** The "nothing has been published yet" lookup — every design is
 * `pending`. Used as the default so a caller resolving instances before
 * any `content:publish` run gets placeholder art everywhere instead of a
 * thrown error. No join-index data exists at this point either, so image/
 * range matching always misses and the host check stays permissive (see
 * `PublishedDesignLookup.isKnownImageHost`'s own doc comment) — the only
 * id `resolveInstance` can produce here is a sparse collection's own
 * rarity-generic fallback, exactly as before this fix. */
export const EMPTY_PUBLISHED_DESIGN_LOOKUP: PublishedDesignLookup = {
  has: () => false,
  getSourceImageUrl: () => undefined,
  getRarity: () => undefined,
  matchByImage: () => undefined,
  matchByRandomness: () => undefined,
  isRangeIndexTrusted: () => false,
  isKnownImageHost: () => true,
};
