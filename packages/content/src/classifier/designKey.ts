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
 * A rich design's human-readable NAME SLUG — the id's final path segment
 * MINUS the `computedMetadataId` suffix (e.g. for id
 * `"vibe-most-wanted/vitalik-jumpterin-1923a7c1"`, this returns
 * `"vitalik-jumpterin"`). Exported so `classify.ts` can look up
 * `registry/designs/<slug>.json`'s per-design override table by the same
 * slug `designKey` embeds, without a second independent slugification
 * (and without needing to strip a hex suffix back off an already-built
 * id).
 */
export function richDesignNameSlug(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
  displayName?: string,
): string {
  return slugify(pickDesignName(normalized, registryEntry, displayName));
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
 * Phase 2c id shape (rewritten — see this file's and `instances/
 * resolveInstance.ts`'s header comments for the ground truth this
 * replaces):
 *
 *   sparse design -> `"<collectionSlug>/<rarity>-generic"` (unchanged —
 *   every design of one rarity in a sparse collection intentionally
 *   collapses onto one shared definition; identity here is the rarity,
 *   nothing about a specific design ever needs to be distinguished).
 *
 *   rich design -> `"<collectionSlug>/<designSlug>-<computedMetadataId>"`,
 *   where `designSlug` is `richDesignNameSlug`'s output — a human-
 *   readable label ONLY, never load-bearing for uniqueness (two designs
 *   sharing a picked name, verified live: 40 of 54 `vibe-most-wanted`
 *   catalog names are duplicates, still get distinct ids because their
 *   `computedMetadataId`s differ) — and the suffix is the design's own
 *   FULL `computedMetadataId` (the vendor's stable per-design identity,
 *   confirmed to survive a catalog republish — ground truth: the
 *   creators REPUBLISHED their card sets, so a name- or image-keyed id
 *   permanently misses roughly half of a rich collection's real live
 *   tokens; `computedMetadataId` does not have this problem).
 *
 * EVIDENCE-BASED DEVIATION FROM THE PLAN'S LITERAL "first 8 hex" TEXT:
 * an earlier version of this function embedded only the first 8 hex
 * characters (the plan's literal spec). Verified FALSE against real,
 * at-scale data once `content:scan-tokens` had observed hundreds of
 * designs: a MongoDB ObjectId's first 4 bytes (8 hex chars) encode a
 * Unix-SECOND timestamp, and a collection's designs are typically
 * bulk-created in batches — `mythic-y2kgames`'s real data has a group of
 * 7 genuinely DIFFERENT designs (distinct `computedMetadataId`s, several
 * sharing the identical `game` value too) all created in the same
 * second, landing on the identical `<nameSlug>-<hex8>` pair. This is a
 * real correctness bug, not a theoretical edge case: two different cards
 * would silently share one id, one's stats/art overwriting the other's
 * in `generated/*.json`'s array (`content:verify`'s own schema/
 * determinism checks don't catch a same-id array collision, since a
 * plain array never asserts key uniqueness the way `manifest.designs`,
 * an object, incidentally does by silently overwriting). A build-time-
 * only "detect and fall back to the full id for just the colliding
 * ones" fix was tried and rejected: `resolveInstance` (a CLIENT, with no
 * lookup table and no way to know in advance which ids some remote build
 * process decided were "colliding") would keep computing the SHORT
 * default for a promoted design and never match the manifest's longer
 * one — this package's own "no lookup table, pure function" architecture
 * makes a build-side-only exception structurally impossible to keep in
 * sync. The full id, always, is the only fix that stays a pure function
 * with no hidden server-side state: longer, less human-readable ids, but
 * `designSlug` still carries all the human-readable signal a UI needs,
 * and full-ObjectId uniqueness is a real, unconditional guarantee.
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

  const nameSlug = richDesignNameSlug(
    normalized,
    registryEntry,
    options.displayName,
  );
  return `${registryEntry.collectionSlug}/${nameSlug}-${options.computedMetadataId}`;
}
