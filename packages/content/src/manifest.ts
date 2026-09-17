import { z } from "zod";

/**
 * The published content snapshot's manifest shape (`generated/manifest.json`,
 * written by `pipeline/build.ts`). One manifest describes ONE immutable
 * `contentVersion` — per the plan's "content pipeline" and "art pinning"
 * rules: a design's pinned art and a wallet's `pending` status are both
 * read relative to whichever manifest is currently published, never
 * relative to the live/raw ingest data.
 *
 * `designs` is keyed by `definitionId` (the classifier's design key,
 * `"<collectionSlug>/<designSlug>"`) — the ONE place `instances/
 * resolveInstance.ts` looks up "is this design published, and if so what
 * art is pinned for it".
 */
export const ManifestDesignEntrySchema = z.object({
  collectionSlug: z.string().min(1),
  /** The art pinned for this design at publish time — per the plan's
   * "Art" rule, the only image the client is ever allowed to render for
   * an opponent's card. Today this is the source `tokenURI` image URL
   * recorded verbatim (documented as a placeholder step until a real
   * asset-pinning/proxy pipeline exists — see `pipeline/build.ts`'s own
   * comment), not yet re-hosted. */
  pinnedImage: z.string().min(1),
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
  getPinnedImage(definitionId: string): string | undefined;
}

export function manifestToPublishedDesignLookup(
  manifest: ContentManifest,
): PublishedDesignLookup {
  return {
    has: (definitionId) => definitionId in manifest.designs,
    getPinnedImage: (definitionId) =>
      manifest.designs[definitionId]?.pinnedImage,
  };
}

/** The "nothing has been published yet" lookup — every design is
 * `pending`. Used as the default so a caller resolving instances before
 * any `content:publish` run gets placeholder art everywhere instead of a
 * thrown error. */
export const EMPTY_PUBLISHED_DESIGN_LOOKUP: PublishedDesignLookup = {
  has: () => false,
  getPinnedImage: () => undefined,
};
