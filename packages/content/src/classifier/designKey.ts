import type { CollectionRegistryEntry } from "../registry/schema";
import type { NormalizedAttributes } from "./normalize";
import { fnv1a32, toHex32 } from "./hash";

/**
 * Step 2 of the plan's classifier: is this design SPARSE or RICH, relative
 * to one collection's reviewed `richTraitKeys`. A design counts as rich
 * only if at least one of the collection's declared rich keys is present
 * WITH A NON-EMPTY sanitized value — an attribute that normalized to an
 * empty string (stripped down to nothing by `sanitizeTraitString`, e.g.
 * `"<script>"`) never promotes a design to rich.
 */
export function isRichDesign(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
): boolean {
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
 * itself one of the collection's custom attributes). */
const NAME_LIKE_KEYS = ["name", "character", "title"];

function pickDesignName(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
  displayName: string | undefined,
): string {
  for (const key of NAME_LIKE_KEYS) {
    const value = normalized.custom[key];
    if (value) return value;
  }
  for (const key of registryEntry.richTraitKeys) {
    const value = normalized.custom[key];
    if (value) return value;
  }
  if (displayName) {
    // Strip a trailing "#123"-style token number so two copies of the
    // exact same rich design (same custom traits, different token
    // numbers) still collapse to the same design key.
    return displayName.replace(/#\s*\d+\s*$/, "").trim() || displayName;
  }
  return "design";
}

/** Short, stable fingerprint of every custom trait VALUE (sorted by key,
 * so key insertion order never affects the result) — the piece that keeps
 * two rich designs with the same name but different other custom traits
 * from colliding into one design key. */
function customTraitFingerprint(normalized: NormalizedAttributes): string {
  const sortedEntries = Object.entries(normalized.custom).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const serialized = sortedEntries.map(([k, v]) => `${k}=${v}`).join("|");
  return toHex32(fnv1a32(serialized)).slice(0, 8);
}

/**
 * Step 2's id shape: sparse designs collapse to one id per rarity;
 * rich designs get one id per distinct (name, custom-trait-fingerprint)
 * pair. Pure — no I/O, no tokenId, no clock; the SAME normalized
 * attributes always produce the SAME design key, which is exactly what
 * lets many tokens collapse into one `CardDefinition`.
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
  const fingerprint = customTraitFingerprint(normalized);
  return `${registryEntry.collectionSlug}/${name}-${fingerprint}`;
}
