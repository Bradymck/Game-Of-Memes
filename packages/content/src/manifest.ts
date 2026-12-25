import { z } from "zod";
import { RaritySchema } from "./schema";
import type { Rarity } from "@gom/engine";

/**
 * The published content snapshot's manifest shape (`generated/manifest.json`,
 * written by `pipeline/build.ts`). One manifest describes ONE immutable
 * `contentVersion` — a design's art source and a wallet's `pending` status
 * are both read relative to whichever manifest is currently published,
 * never relative to the live/raw ingest data.
 *
 * `designs` is keyed by `definitionId` (the classifier's design key,
 * `classifier/designKey.ts`'s `"<collectionSlug>/<rarity>-generic"` or
 * `"<collectionSlug>/<designSlug>-<hex8>"` shape) — the ONE place
 * `instances/resolveInstance.ts` looks up "is this design published, and
 * if so what image source does it have".
 *
 * Phase 2c (ground truth: the creators REPUBLISHED their card sets, so a
 * live token's own image doesn't reliably join back to the design catalog
 * — see `instances/resolveInstance.ts`'s header comment): the join-index
 * machinery this manifest used to carry (`CollectionJoinIndex` —
 * `imageIndex`/`rangeIndex`/`rangeIndexValid`/`knownImageHosts`) is
 * REMOVED entirely. Identity no longer needs a lookup table at all — a
 * rich design's id is a pure function of its own `computedMetadataId`
 * (`designKey.ts`), so `resolveInstance` computes it directly instead of
 * matching a live token against a table built at `content:build` time.
 */
export const ManifestDesignEntrySchema = z.object({
  collectionSlug: z.string().min(1),
  /**
   * The design's own `imageUrl` from Wield's resolved metadata, recorded
   * verbatim — a SECONDARY, display-only hint (per the plan's "Keep
   * canonical image only as a secondary hint for display, never as the
   * key" rule), never consulted for identity/resolution.
   *
   * NOT pinned — nothing here re-hosts the bytes. Stage 2b serves every
   * card image through a same-origin proxy restricted to exactly the URLs
   * recorded here (so a third-party host is never embedded directly in a
   * page an opponent's browser loads); true asset re-hosting/pinning
   * (downloading the bytes into this project's own storage) is Phase 6's
   * job, tracked in `STATE.md`, not done here. `pinned` stays a literal
   * `false` on every entry until that phase lands.
   */
  sourceImageUrl: z.string().min(1),
  pinned: z.boolean(),
  /** This design's own classified rarity — recorded so a caller can check
   * rarity-level facts about a published design (e.g. `deck/format.ts`'s
   * copy-cap rules) without needing the full `CardDefinition` object. */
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
  /** Checksum of `raw/observed/<slug>.json` (Phase 2c's `content:
   * scan-tokens` output — designs observed live but absent from the
   * bulk catalog, see `pipeline/ingest.ts`'s header comment) — `undefined`
   * for a collection with no observed-design snapshot yet (every sparse
   * collection; a rich collection before its first `content:scan-tokens`
   * run). */
  observedChecksum: z.string().optional(),
});

export const ContentManifestSchema = z.object({
  contentVersion: z.string().min(1),
  /** Set by `pipeline/publish.ts` (the one place a timestamp is allowed
   * per the determinism rule — `pipeline/build.ts` itself never reads the
   * clock). Absent on a `build`-only (unpublished) manifest. */
  publishedAt: z.string().optional(),
  collections: z.record(z.string(), CollectionManifestEntrySchema),
  designs: z.record(z.string(), ManifestDesignEntrySchema),
});

export type ManifestDesignEntry = z.infer<typeof ManifestDesignEntrySchema>;
export type CollectionManifestEntry = z.infer<
  typeof CollectionManifestEntrySchema
>;
export type ContentManifest = z.infer<typeof ContentManifestSchema>;

export function parseContentManifest(data: unknown): ContentManifest {
  return ContentManifestSchema.parse(data);
}

/**
 * The read-only view `instances/resolveInstance.ts` needs of "what's
 * published" — deliberately narrower than the full `ContentManifest` type
 * so a test can hand it a two-line fake instead of a whole manifest
 * object. `manifestToPublishedDesignLookup` below adapts a real
 * `ContentManifest` to this shape.
 */
export interface PublishedDesignLookup {
  has(definitionId: string): boolean;
  /** The design's recorded source image URL — NOT a guarantee the bytes
   * are pinned anywhere this package controls; see
   * `ManifestDesignEntrySchema`'s own doc comment. A caller that renders
   * this to a client must go through a same-origin proxy restricted to
   * exactly the URLs this lookup returns, never embed it directly. */
  getSourceImageUrl(definitionId: string): string | undefined;
  /** This design's own classified rarity. `undefined` for an id absent
   * from the manifest. */
  getRarity(definitionId: string): Rarity | undefined;
}

export function manifestToPublishedDesignLookup(
  manifest: ContentManifest,
): PublishedDesignLookup {
  return {
    has: (definitionId) => definitionId in manifest.designs,
    getSourceImageUrl: (definitionId) =>
      manifest.designs[definitionId]?.sourceImageUrl,
    getRarity: (definitionId) => manifest.designs[definitionId]?.rarity,
  };
}

/** The "nothing has been published yet" lookup — every design is
 * `pending`. Used as the default so a caller resolving instances before
 * any `content:publish` run gets placeholder art everywhere instead of a
 * thrown error. */
export const EMPTY_PUBLISHED_DESIGN_LOOKUP: PublishedDesignLookup = {
  has: () => false,
  getSourceImageUrl: () => undefined,
  getRarity: () => undefined,
};
