import { z } from "zod";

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
}

export function manifestToPublishedDesignLookup(
  manifest: ContentManifest,
): PublishedDesignLookup {
  return {
    has: (definitionId) => definitionId in manifest.designs,
    getSourceImageUrl: (definitionId) =>
      manifest.designs[definitionId]?.sourceImageUrl,
  };
}

/** The "nothing has been published yet" lookup — every design is
 * `pending`. Used as the default so a caller resolving instances before
 * any `content:publish` run gets placeholder art everywhere instead of a
 * thrown error. */
export const EMPTY_PUBLISHED_DESIGN_LOOKUP: PublishedDesignLookup = {
  has: () => false,
  getSourceImageUrl: () => undefined,
};
