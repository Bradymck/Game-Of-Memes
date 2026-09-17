import type { CollectionRegistryEntry } from "../registry/schema";
import type { NormalizedAttributes } from "./normalize";

/**
 * True when `registryEntry.editionOverride` is set and this design carries
 * a non-empty value for its `traitKey` — per finding #2's reviewed
 * rotten-riches case: the 5 designs carrying a custom `Edition` trait
 * ("1 of 1", "2 of 4", ...) are one-of-a-kind items that get their own
 * `CardDefinition` (never collapsed into the sparse `-generic` bucket)
 * even though `rotten-riches.richTraitKeys` is otherwise empty (every
 * other design in that 1000-design collection really is sparse — see
 * that collection's own registry notes). Kept separate from
 * `richTraitKeys` on purpose rather than just adding `"edition"` to that
 * list: `pickDesignName` below must name an edition-override design from
 * its own `displayName` (there is no meaningful "name" custom trait on
 * these 5 rows — see `classify.ts`'s edition-override handling for why
 * silently falling through to the raw `"1 of 1"` trait VALUE as a name
 * would be wrong), and keeping the two mechanisms independent means
 * `pickDesignName`'s existing richTraitKeys-value fallback (correct for
 * `mythic-y2kgames`'s `game` trait, see below) never has to special-case
 * this one collection's override key.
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
 * Step 2 of the plan's classifier: is this design SPARSE or RICH, relative
 * to one collection's reviewed `richTraitKeys` (plus, independently, its
 * `editionOverride` — see `hasEditionOverride` above). A design counts as
 * rich only if at least one of the collection's declared rich keys is
 * present WITH A NON-EMPTY sanitized value — an attribute that normalized
 * to an empty string (stripped down to nothing by `sanitizeTraitString`,
 * e.g. `"<script>"`) never promotes a design to rich.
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

/** Strips a trailing "#123"-style token number so many copies of the same
 * design (same custom traits, different token numbers) still collapse to
 * the same design key/name. */
function stripTokenNumber(value: string): string {
  return value.replace(/#\s*\d+\s*$/, "").trim() || value;
}

/**
 * Finding NEW-3: rotten-riches' 5 real `editionOverride` designs
 * ("1 of 1", "2 of 4", "3 of 4", "4 of 4", "1 of 4") each mint under a
 * per-token numbered `displayName` ("Rotten Riches #1".."#5") that all
 * collapse to the SAME base string once `stripTokenNumber` strips the
 * "#N" — before this fix, `pickDesignName`'s plain `displayName` fallback
 * (there is no name-like custom trait on these rows, and
 * `editionOverride.traitKey` is deliberately kept out of `richTraitKeys`,
 * see `hasEditionOverride`'s own doc comment) produced the IDENTICAL
 * picked name ("Rotten Riches") for all 5, forcing `pipeline/
 * buildContent.ts`'s collision-disambiguation path to tell them apart —
 * which it did with a vendor-id suffix (finding NEW-2's OWN bug), and
 * displayed all 5 under the same misleading "Rotten Riches #1".."#5"
 * per-TOKEN name rather than a name that actually describes the design.
 * Folding the edition value into the name itself ("Rotten Riches (1 of
 * 1)") fixes both problems at once: the 5 real edition values are already
 * pairwise distinct, so this alone makes the 5 designs' NATURAL keys
 * distinct (no vendor-id suffix needed), and the name now actually
 * communicates what makes each of these one-of-a-kind items unique.
 * Returns `undefined` (never called) for a normal, non-edition design so
 * `pickDesignName`'s existing NAME_LIKE_KEYS / richTraitKeys / displayName
 * fallbacks are completely unaffected for every other collection.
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
 * Step 2's id shape: sparse designs collapse to one id per rarity; rich
 * designs get one id per distinct picked NAME (`pickDesignName` above),
 * slugified — `"<collectionSlug>/<slugified-name>"`, no other component.
 *
 * REWRITTEN (finding #3, verified against live data): this used to append
 * a fingerprint of every custom trait VALUE (sorted) to the name, e.g.
 * `"<slug>/<name>-<hash-of-custom-traits>"`, specifically so two rich
 * designs sharing a name but differing in some OTHER custom trait still
 * got distinct ids. That assumption breaks on `vibe-most-wanted`'s real
 * data: its second rich trait, `crime`, is 51 DISTINCT FREE-FORM
 * sentences across 54 designs (not a small closed vocabulary) — fine as
 * flavor text, but wrong to fold into an id's IDENTITY component. Rich
 * identity is the picked NAME alone now; verified against the real
 * ingested `vibe-most-wanted` data that all 54 designs' own `name` custom
 * trait values are already pairwise distinct once slugified (no
 * collision), so dropping the fingerprint loses no real distinctness on
 * the one collection whose free-form second trait made the fingerprint
 * approach unsound in the first place. `mythic-y2kgames` (rich on `game`
 * alone, not `name`) is unaffected either way — its fingerprint used to
 * be a function of `game` alone too, so this is a no-op for that
 * collection's ids.
 *
 * Pure — no I/O, no tokenId, no clock; the SAME normalized attributes
 * always produce the SAME design key, which is exactly what lets many
 * tokens collapse into one `CardDefinition`.
 *
 * Throws if `normalized.rarity` is missing — every real VibeMarket
 * tokenURI carries a `Rarity` trait (per the plan's verified facts); a
 * design with none is malformed input a caller must have already
 * filtered out (ingest/`resolveInstance` both check this before calling
 * in) rather than something this pure function should paper over with a
 * guessed default rarity.
 */
export function designKey(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
  displayName?: string,
): string {
  if (!normalized.rarity) {
    throw new Error(
      `designKey: normalized attributes have no recognized Rarity (collection "${registryEntry.collectionSlug}")`,
    );
  }

  if (!isRichDesign(normalized, registryEntry)) {
    return `${registryEntry.collectionSlug}/${normalized.rarity.toLowerCase()}-generic`;
  }

  const name = slugify(pickDesignName(normalized, registryEntry, displayName));
  return `${registryEntry.collectionSlug}/${name}`;
}
