import { stableChecksum } from "../classifier/hash";

/**
 * A small, permanent registry-level exclusion list — designs that must
 * NEVER appear in this repo's committed content (generated definitions,
 * the manifest, or any committed raw/observed snapshot), regardless of
 * what the vendor's live catalog says. Deliberately identified by
 * `computedMetadataId` and by a HASH of a normalized trait value, never
 * by the plaintext name/trait value itself: per this repo's IDENTITY
 * SEPARATION rule, the reason a design is excluded must never itself be
 * written into a committed file, so this list can never carry the very
 * string it exists to keep out.
 *
 * An excluded design still resolves normally at RUNTIME for a wallet
 * that happens to own it (`chain/resolveOwnedInstances.ts`'s pending
 * path — this list is never consulted there) — exclusion only ever
 * applies at BUILD time (`pipeline/buildContent.ts`) and at ingest/scan
 * time (`pipeline/ingest.ts`, `pipeline/scanTokens.ts`), so the repo
 * itself never carries the design's data, without breaking that one
 * wallet's ability to actually play the card it owns.
 *
 * TWO mechanisms, because ONE alone proved insufficient against real
 * data: a `vibe-most-wanted` design whose creator-authored custom `name`
 * trait happens to equal this repo owner's handle was found, during
 * Phase 2c's real `content:ingest`/`content:scan-tokens` runs, minted
 * under THREE different `computedMetadataId`s (the vendor's own
 * republish mechanism assigns a new id each time a design is
 * re-listed, but keeps the creator's `name` trait unchanged) — a
 * purely id-based list would have to be re-extended by hand every time
 * the vendor republishes it again. `EXCLUDED_NAME_TRAIT_HASHES` closes
 * that gap generically: it matches on a HASH of the normalized `name`
 * trait value (never the plaintext), so a FUTURE republish under a
 * yet-another new id is still excluded automatically. `EXCLUDED_DESIGNS`
 * (by id) is kept too, as defense-in-depth for the specific ids already
 * observed, and as the mechanism for a future exclusion that has no
 * name-trait signal to hash at all.
 */

export interface ExcludedDesign {
  collectionSlug: string;
  /** The design's own vendor `computedMetadataId`, hex — matched against
   * a raw catalog/observed sample's own `id` field (the same value,
   * confirmed identical for active designs — see `vendor/objectId.ts`'s
   * header comment). */
  computedMetadataId: string;
  /** Always the neutral literal `"reserved"` — never a free-text reason,
   * which is exactly the kind of field that would eventually leak
   * whatever made a design worth excluding. */
  reason: "reserved";
}

/** Every `computedMetadataId` observed, as of this content version, for
 * the one excluded design named in this file's header comment — three
 * distinct ids from three separate mints/republishes of the same
 * creator-authored design. */
export const EXCLUDED_DESIGNS: readonly ExcludedDesign[] = [
  {
    collectionSlug: "vibe-most-wanted",
    computedMetadataId: "69815149652fe76ed43ccf50",
    reason: "reserved",
  },
  {
    collectionSlug: "vibe-most-wanted",
    computedMetadataId: "6942f2390922a7377a3363a5",
    reason: "reserved",
  },
  {
    collectionSlug: "vibe-most-wanted",
    computedMetadataId: "694dabb0e3fa42c295af69f1",
    reason: "reserved",
  },
];

/**
 * `stableChecksum` (`classifier/hash.ts`, FNV-1a-based — not
 * cryptographic; a benign anti-storage measure, never a security
 * boundary) of the LOWERCASED, TRIMMED `name` custom trait value for a
 * design that must be excluded regardless of which `computedMetadataId`
 * the vendor's republish mechanism assigns it next. Matched only against
 * a trait literally keyed `name` (case-insensitive) — never any other
 * trait, and never the top-level catalog `name` field (which is always
 * a generic `"<collection> #<serial>"` label, not the creator-authored
 * value this exclusion is actually about).
 */
export const EXCLUDED_NAME_TRAIT_HASHES: Readonly<
  Record<string, readonly string[]>
> = {
  "vibe-most-wanted": ["f0a256e04c3cc67e"],
};

const EXCLUDED_IDS_BY_COLLECTION: ReadonlyMap<
  string,
  ReadonlySet<string>
> = new Map(
  (function group(): [string, Set<string>][] {
    const map = new Map<string, Set<string>>();
    for (const entry of EXCLUDED_DESIGNS) {
      const set = map.get(entry.collectionSlug) ?? new Set<string>();
      set.add(entry.computedMetadataId);
      map.set(entry.collectionSlug, set);
    }
    return [...map.entries()];
  })(),
);

/** Whether `computedMetadataId` (a raw design/token sample's own `id`) is
 * on the permanent by-id exclusion list for `collectionSlug`. */
export function isExcludedDesignId(
  collectionSlug: string,
  computedMetadataId: string,
): boolean {
  return (
    EXCLUDED_IDS_BY_COLLECTION.get(collectionSlug)?.has(computedMetadataId) ??
    false
  );
}

/** Whether any of `traits` (raw `{key, value}[]`, as `RawDesignSample`/
 * a vendor design row carries them) has a `name`-keyed entry whose
 * normalized (lowercased, trimmed) value hashes to an entry on
 * `EXCLUDED_NAME_TRAIT_HASHES` for `collectionSlug`. */
export function isExcludedByNameTrait(
  collectionSlug: string,
  traits: readonly { key: string; value: string }[],
): boolean {
  const hashes = EXCLUDED_NAME_TRAIT_HASHES[collectionSlug];
  if (!hashes || hashes.length === 0) return false;
  for (const trait of traits) {
    if (trait.key.toLowerCase() !== "name") continue;
    const normalizedValue = trait.value.toLowerCase().trim();
    if (normalizedValue.length === 0) continue;
    if (hashes.includes(stableChecksum(normalizedValue))) return true;
  }
  return false;
}

/** The one check every caller (`pipeline/ingest.ts`,
 * `pipeline/scanTokens.ts`, `pipeline/buildContent.ts`) shares — a
 * design is excluded if EITHER mechanism matches. */
export function isExcludedDesign(
  collectionSlug: string,
  computedMetadataId: string,
  traits: readonly { key: string; value: string }[] = [],
): boolean {
  return (
    isExcludedDesignId(collectionSlug, computedMetadataId) ||
    isExcludedByNameTrait(collectionSlug, traits)
  );
}
