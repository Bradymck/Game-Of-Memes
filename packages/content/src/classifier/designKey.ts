import type { CollectionRegistryEntry } from "../registry/schema";
import type { NormalizedAttributes } from "./normalize";

/**
 * True when `registryEntry.editionOverride` is set and this design carries
 * a non-empty value for its `traitKey` — the reviewed rotten-riches case:
 * the 5 designs carrying a custom `Edition` trait ("1 of 1", "2 of 4", ...)
 * are one-of-a-kind items that get their own `CardDefinition` (never
 * collapsed into the sparse `-generic` bucket) even though
 * `rotten-riches.richTraitKeys` is otherwise empty (every other design in
 * that 1000-design collection really is sparse — see that collection's
 * own registry notes).
 */
function hasEditionOverride(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
): boolean {
  const override = registryEntry.editionOverride;
  if (!override) return false;
  const value = normalized.custom[override.traitKey];
  return typeof value === "string" && value.length > 0;
}

/**
 * Is this design SPARSE or RICH, relative to one collection's reviewed
 * `richTraitKeys` (plus, independently, its `editionOverride` — see
 * `hasEditionOverride` above). A design counts as rich only if at least
 * one of the collection's declared rich keys is present WITH A NON-EMPTY
 * sanitized value — an attribute that normalized to an empty string
 * (stripped down to nothing by `sanitizeTraitString`) never promotes a
 * design to rich.
 *
 * This is the PER-TOKEN signal (do THIS token's own normalized attributes
 * carry a rich trait). `classify.ts`'s `ClassifyOptions.richOverride`
 * layers a COLLECTION-LEVEL signal on top for the owned/pending token
 * path (Phase 2c ground truth: a rich collection's resolved metadata can
 * legitimately come back with an empty `traits[]` for a token whose
 * design the vendor hasn't fully described yet — that token is still a
 * Creature of an unknown character, never demoted to the sparse bucket
 * just because this one signal is empty).
 */
export function isRichDesign(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
): boolean {
  if (hasEditionOverride(normalized, registryEntry)) return true;
  return registryEntry.richTraitKeys.some((key) => {
    const value = normalized.custom[key];
    return typeof value === "string" && value.length > 0;
  });
}

function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "design";
}

/** Priority order for picking WHICH custom trait names a rich design,
 * when more than one is present — a `name`-shaped key wins over a
 * `richTraitKeys` entry that merely differentiates the design indirectly
 * (e.g. `game`, where the character IS the design but "name" wasn't
 * itself one of the collection's custom attributes). An edition-override
 * design (see `hasEditionOverride` above) is handled separately by
 * `editionDisplayName` below, BEFORE either of these loops ever runs. */
const NAME_LIKE_KEYS = ["name", "character", "title"];

/** Strips a trailing "#123"-style token number so a representative
 * per-token `displayName` still reads as a design name. */
function stripTokenNumber(value: string): string {
  return value.replace(/#\s*\d+\s*$/, "").trim() || value;
}

/**
 * Rotten-riches' 5 real `editionOverride` designs ("1 of 1", "2 of 4",
 * "3 of 4", "4 of 4", "1 of 4") each mint under a per-token numbered
 * `displayName` ("Rotten Riches #1".."#5") that all collapse to the SAME
 * base string once `stripTokenNumber` strips the "#N" — folding the
 * edition value into the name itself ("Rotten Riches (1 of 1)") makes the
 * name actually communicate what makes each of these one-of-a-kind items
 * unique (identity/uniqueness itself now comes from `computedMetadataId`,
 * not from the name — see this file's header comment — so this is a
 * display-quality concern only, not a collision-avoidance one anymore).
 * Returns `undefined` (never called) for a normal, non-edition design.
 */
export function editionDisplayName(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
  displayName: string | undefined,
): string | undefined {
  const override = registryEntry.editionOverride;
  if (!override) return undefined;
  const editionValue = normalized.custom[override.traitKey];
  if (typeof editionValue !== "string" || editionValue.length === 0) {
    return undefined;
  }
  const rawBase = displayName ?? registryEntry.displayName;
  const base = stripTokenNumber(rawBase);
  return `${base} (${editionValue})`;
}

function pickDesignName(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
  displayName: string | undefined,
): string {
  const edition = editionDisplayName(normalized, registryEntry, displayName);
  if (edition) return edition;
  for (const key of NAME_LIKE_KEYS) {
    const value = normalized.custom[key];
    if (value) return value;
  }
  for (const key of registryEntry.richTraitKeys) {
    const value = normalized.custom[key];
    if (value) return value;
  }
  if (displayName) return stripTokenNumber(displayName);
  return "design";
}

/**
 * A rich design's human-readable NAME SLUG — DISPLAY ONLY, never part of
 * `designKey`'s output (review finding #1: an id is EXACTLY
 * `"<collectionSlug>/<computedMetadataId>"`, no name slug at all — see
 * `definitionIdForToken`'s doc comment). Exported so `classify.ts` can (a)
 * build a human-readable `name` field and (b) look up
 * `registry/designs/<slug>.json`'s per-design override table by this same
 * slug, independent of identity.
 */
export function richDesignNameSlug(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
  displayName?: string,
): string {
  return slugify(pickDesignName(normalized, registryEntry, displayName));
}

/**
 * REVIEW FINDING #1 (BLOCKER, fixed): the ONE shared function every
 * caller (`packages/content`'s build pipeline, `apps/web`'s
 * `/api/collection` read path via `resolveInstance`, and `apps/match`'s
 * `resolvePending.ts`) must use to turn a rich design's vendor identity
 * into its `definitionId`. A rich id is now EXACTLY
 * `"<collectionSlug>/<computedMetadataId>"` — no name slug, ever.
 *
 * Root cause this replaces: `designKey`'s previous rich-id shape,
 * `"<collectionSlug>/<designSlug>-<computedMetadataId>"`, embedded a
 * name slug derived from `pickDesignName`, which reads the vendor's
 * CUSTOM TRAITS first (`richTraitKeys`, e.g. `vibe-most-wanted`'s
 * `name`/`crime`) and only falls back to the per-token `displayName`
 * (a generic, non-unique "Vibe Most Wanted #3"-style label) when no
 * custom trait is present. Confirmed live: the owner-listing endpoint
 * (`apps/web`'s `/api/collection` read path) can return a resolved
 * token with `metadata.traits: []` for the SAME `computedMetadataId`
 * that the per-token/vendor-fetch endpoint (`apps/match`'s
 * `resolvePending.ts`) returns WITH a populated `name`/`crime` trait —
 * both endpoints "successfully" resolve the token's identity
 * (`computedMetadataId` agrees), but the OLD id function's name-slug
 * component silently diverged (`"vibe-most-wanted/vibe-most-wanted-
 * <cmid>"` client-side vs `"vibe-most-wanted/gaypt-<cmid>"` server-
 * side), so every legitimate pending-card claim was rejected as
 * `INVALID_DECK_CLAIM` and a published design could be wrongly flagged
 * pending. The vendor's own `computedMetadataId` is ALREADY a globally
 * unique, stable-per-design identity (see `vendor/objectId.ts`'s header
 * comment) — a name slug was never load-bearing for uniqueness, only
 * for human readability, and human readability belongs on `name`
 * (`richDesignNameSlug`/`pickDesignName`, still used for DISPLAY only —
 * see `classify.ts`), never on identity.
 *
 * Pure: no I/O, no normalization, no trait lookup — a plain string
 * template of its two inputs, so it can never itself be a source of
 * cross-vendor-shape drift.
 */
export function definitionIdForToken(input: {
  collectionSlug: string;
  computedMetadataId: string;
}): string {
  return `${input.collectionSlug}/${input.computedMetadataId}`;
}

export interface DesignKeyOptions {
  displayName?: string;
  /**
   * Phase 2c: the vendor's own resolved design identity for this token/
   * sample (`vendor/objectId.ts`'s `objectIdBufferToHex` output) — REQUIRED
   * when `rich` (or the design's own per-token attributes) resolves to a
   * rich design. This is now the sole identity key for a rich design
   * (never a name, never an image hash, never a token-range/Randomness
   * signal — see the file header and `instances/resolveInstance.ts`'s
   * header comment for why those were removed). Omitted for a sparse
   * design, which never needs one.
   */
  computedMetadataId?: string;
  /**
   * Phase 2c: forces the rich/sparse decision instead of recomputing
   * `isRichDesign` from `normalized` alone — set by `classify.ts`'s
   * `ClassifyOptions.richOverride` for the owned/pending-token path (a
   * rich collection's resolved metadata can legitimately have an empty
   * `traits[]` for a token whose full design description the vendor
   * hasn't backfilled yet; that token is still a Creature of the
   * collection's rich kind, never demoted to sparse). `undefined` lets
   * this function fall back to the per-token `isRichDesign` check, which
   * is exactly what every ingest/build-time caller (real per-design
   * catalog/observed rows, which always carry their own real traits)
   * wants.
   */
  rich?: boolean;
}

/**
 * Id shape, REWRITTEN by review finding #1 (BLOCKER) — see
 * `definitionIdForToken`'s doc comment above for the full root-cause
 * story this replaces, and `instances/resolveInstance.ts`'s header
 * comment for the ground truth behind `computedMetadataId` itself:
 *
 *   sparse design -> `"<collectionSlug>/<rarity>-generic"` (unchanged —
 *   every design of one rarity in a sparse collection intentionally
 *   collapses onto one shared definition; identity here is the rarity,
 *   nothing about a specific design ever needs to be distinguished).
 *
 *   rich design -> `definitionIdForToken({collectionSlug,
 *   computedMetadataId})`, i.e. EXACTLY
 *   `"<collectionSlug>/<computedMetadataId>"` — the design's own FULL
 *   vendor ObjectId, with NO name slug anywhere in the id. A picked
 *   design name (`richDesignNameSlug`/`pickDesignName`) is a DISPLAY
 *   concern only (`classify.ts`'s `name` field) and is never consulted
 *   here — two vendor API shapes for the identical token (an
 *   owner-listing item with `traits: []` vs. a per-token/vendor-fetch
 *   response with populated `traits`) can legitimately disagree on what
 *   name to DISPLAY while still agreeing, always, on
 *   `computedMetadataId` — which is the only thing this function reads.
 *   `computedMetadataId` alone is also a stronger uniqueness guarantee
 *   than any name-based scheme ever was: 40 of 54 real `vibe-most-wanted`
 *   catalog names are duplicates, and the earlier "first 8 hex chars"
 *   attempt at shortening the id (see `vendor/objectId.ts`'s "rejected
 *   shorter form" note) collided in practice at real scale — the FULL id
 *   is required for both correctness properties (cross-vendor-shape
 *   agreement AND collision-freedom), not just one.
 *
 * Pure — no I/O, no tokenId, no clock, no lookup table: the SAME
 * `(normalized, registryEntry, computedMetadataId)` always produces the
 * SAME design key, computable by a client, the match server, and the
 * ingest pipeline independently and identically (the determinism HARD
 * RULE this stage's server-side pending-card verification depends on).
 *
 * Throws if `normalized.rarity` is missing, or if the resolved design is
 * rich and no `computedMetadataId` was supplied — both are malformed-
 * input conditions a caller must have already filtered out (every real
 * caller either drops the sample/token or takes the `NO_METADATA`
 * pending path before ever calling this for a rich design with no id).
 */
export function designKey(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
  options: DesignKeyOptions = {},
): string {
  if (!normalized.rarity) {
    throw new Error(
      `designKey: normalized attributes have no recognized Rarity (collection "${registryEntry.collectionSlug}")`,
    );
  }

  const rich = options.rich ?? isRichDesign(normalized, registryEntry);

  if (!rich) {
    return `${registryEntry.collectionSlug}/${normalized.rarity.toLowerCase()}-generic`;
  }

  if (!options.computedMetadataId) {
    throw new Error(
      `designKey: rich design requires a computedMetadataId (collection "${registryEntry.collectionSlug}")`,
    );
  }

  return definitionIdForToken({
    collectionSlug: registryEntry.collectionSlug,
    computedMetadataId: options.computedMetadataId,
  });
}
