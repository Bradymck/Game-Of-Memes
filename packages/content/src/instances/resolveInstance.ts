import type { CardDefinition, Rarity } from "@gom/engine";
import type { CollectionRegistryEntry } from "../registry/schema";
import type { CardInstance } from "../schema";
import { CardInstanceSchema } from "../schema";
import { PLACEHOLDER_CARD_IMAGE } from "../constants";
import { normalizeAttributes } from "../classifier/normalize";
import type { NormalizedAttributes } from "../classifier/normalize";
import { designKey, isRichDesign } from "../classifier/designKey";
import { classify } from "../classifier/classify";
import { rarityFromOnChainValue } from "../baseStats";
import type { PublishedDesignLookup } from "../manifest";
import { EMPTY_PUBLISHED_DESIGN_LOOKUP } from "../manifest";

/**
 * `instances/`: builds a `CardInstance` (a specific owned NFT) from the
 * vendor's own RESOLVED design metadata for that token — a `CardInstance`
 * references a `CardDefinition` (the design, produced by
 * `classifier/classify`) by `definitionId`.
 *
 * PHASE 2C REWRITE — ROOT CAUSE CORRECTED, NOT A LAG.
 *
 * An earlier version of this file (and `chain/resolveOwnedInstances.ts`)
 * joined a live token back to its design by canonicalized IMAGE URL,
 * against a join index built at `content:build` time from the vendor's
 * bulk `all-metadata` design catalog. That was diagnosed, at the time, as
 * a "vendor catalog LAG" — the bulk endpoint being measurably behind its
 * own per-token endpoint, expected to narrow with a re-ingest cadence.
 *
 * An independent reviewer verified against the LIVE API that this
 * diagnosis was wrong: the creators REPUBLISHED their card sets. A live
 * token's own `computedMetadataId` can point at a design the bulk
 * `all-metadata` catalog no longer lists AT ALL — not because the catalog
 * hasn't caught up yet, but because that design was RETIRED and replaced.
 * This is catalog REPLACEMENT, not lag, and it does not self-heal with a
 * re-ingest: `includeInactive=true` on the bulk endpoint changes nothing
 * (verified live). An image-keyed join therefore misses ~50% of a rich
 * collection's real live tokens PERMANENTLY, no matter how often
 * `content:ingest` reruns.
 *
 * The fix is not a better join — it's not needing one. The vendor exposes
 * the RESOLVED design directly, per token:
 *
 *   `GET /vibe/boosterbox/?contractAddress=<addr>&tokenId=<id>
 *        &chainId=8453&includeMetadata=true` (API-KEY header) ->
 *   `boosterBox.computedMetadataId` (a MongoDB ObjectId; STABLE per
 *   design, survives a republish) and `boosterBox.metadata` (name,
 *   description, imageUrl, unopenedImageUrl, traits[], wear, foil).
 *
 * The SAME `computedMetadataId` + `metadata` pair rides along on every
 * item of the owner listing (`GET /vibe/boosterbox/owner/{owner}
 * ?chainId=8453&includeMetadata=true` — note the `includeMetadata=true`
 * param, which the pre-Phase-2c owner-fetch was missing and which is
 * REQUIRED for these fields to appear at all; verified live against a
 * real holder), so `chain/resolveOwnedInstances.ts` never needs a second
 * network call per owned token.
 *
 * `classifier/designKey.ts`'s rich-design id is now keyed DIRECTLY on
 * `computedMetadataId` (`"<slug>/<designSlug>-<hex8>"`) — a pure function
 * of the vendor's own resolved metadata, needing no lookup table at all.
 * Every join-index mechanism this file used to depend on (`imageIndex`,
 * `rangeIndex`/the Randomness-in-tokenRange fallback, `knownImageHosts`,
 * `PendingReason.RANGE_CANDIDATE_UNVERIFIED`, `ResolvedVia: "image"`) is
 * REMOVED — see `manifest.ts`'s header comment for the schema side of
 * this. A rich design's own `imageUrl` is kept only as a SECONDARY,
 * display-only hint (`manifest.ts`'s `sourceImageUrl`), never consulted
 * for identity.
 *
 * The only remaining `pending` case for a design match failure is
 * `NO_METADATA`: a token whose owner-listing item lacked
 * `computedMetadataId`/resolved `metadata` entirely (the on-chain-tokenURI
 * fallback path — see `chain/resolveOwnedInstances.ts`'s header comment
 * for when this triggers) and whose collection is rich, so there is no
 * vendor-resolved identity to key a design off of at all. A SPARSE
 * collection never hits this — its id is the rarity alone, which the
 * fallback's own verified on-chain rarity always supplies.
 *
 * Per the plan's "Art" rule ("the game renders only images pinned into a
 * published content snapshot ... `pending` cards render placeholder art
 * until the next publish. No third-party image URL is ever rendered live
 * to an opponent."), a token's own raw resolved `imageUrl` is deliberately
 * NEVER used as `instanceArt.image` here — only the manifest's recorded
 * source image URL (once published) or the shared placeholder.
 */

export interface ResolvedTokenMetadata {
  name?: string;
  imageUrl?: string;
  /** Creator custom traits, `{key, value}[]` — the SAME shape the bulk
   * `all-metadata` catalog's `traits` field uses (verified identical on
   * the per-token/owner-listing `metadata.traits` shape too). Empty for a
   * sparse design, or for a rich design the vendor hasn't fully described
   * yet (see `ClassifyOptions.richOverride`'s doc comment for why that
   * does NOT demote the token to sparse). */
  traits: readonly { key: string; value: string }[];
  wear?: string;
  foil?: string;
}

export interface ResolveInstanceInput {
  contractAddress: string;
  chainId: 8453;
  tokenId: string;
  /**
   * The on-chain rarity value exactly as `ChainReader.getRarities`/the
   * vendor's own numeric `rarity` field return it (0-5; 0 = unopened/not
   * yet assigned) — never a pre-mapped `Rarity` enum. This is the ONE
   * place "0 means not opened yet" is enforced, so every caller (owned-
   * token resolution, the round-trip gate, the match server's pending-
   * card verification) gets the identical `UNOPENED` check instead of
   * three drifting reimplementations of it.
   */
  rarityOnChain: number;
  /**
   * The vendor's own resolved design identity for this token
   * (`vendor/objectId.ts`'s hex form) — `undefined` ONLY for the
   * on-chain-tokenURI fallback path (see `chain/resolveOwnedInstances.ts`'s
   * header comment for when the owner-listing item lacks this).
   */
  computedMetadataId?: string;
  metadata: ResolvedTokenMetadata;
  registryEntry: CollectionRegistryEntry;
  contentVersion: string;
  /** What's currently published — controls `pending`/pinned art. Defaults
   * to "nothing published yet" so a caller who hasn't run
   * `content:build`/`content:publish` still gets a valid (all-placeholder,
   * all-`pending`) result instead of a required argument they don't have
   * yet. */
  manifest?: PublishedDesignLookup;
}

/** Why an otherwise-valid, opened token resolved to a `pending` instance
 * with NO real definition behind it — distinct from the pre-existing,
 * unlabeled `pending` meaning ("this real definitionId just isn't in the
 * published manifest yet"), which leaves `pendingReason` unset.
 * `NO_METADATA` — a rich collection's token had no vendor-resolved
 * `computedMetadataId` available at all (the on-chain-tokenURI fallback
 * path, which never carries one) — there is no safe way to identify WHICH
 * design this is without it. */
export type PendingReason = "NO_METADATA";

/** Which signal produced this instance's `definitionId` — `"vendor"`: a
 * rich design keyed directly on its own `computedMetadataId`.
 * `"sparse-generic"`: a sparse collection's own deterministic
 * rarity-generic id (always correct by construction, needs no vendor
 * identity at all). */
export type ResolvedVia = "vendor" | "sparse-generic";

export interface ResolveInstanceResult {
  ok: true;
  instance: CardInstance;
  definitionId: string;
  /** Set only for the `NO_METADATA` failure mode described above — absent
   * for every other resolution, including the pre-existing "correctly
   * resolved, just not published yet" pending case. */
  pendingReason?: PendingReason;
  /** Absent when `pendingReason` is set (a pending sentinel id was never
   * "resolved via" anything). */
  resolvedVia?: ResolvedVia;
}

export type ResolveInstanceFailureCode = "UNOPENED" | "MALFORMED_METADATA";

export interface ResolveInstanceFailure {
  ok: false;
  code: ResolveInstanceFailureCode;
  reason: string;
}

const NO_METADATA_SUFFIX = "pending-no-metadata";

function pendingSentinelId(collectionSlug: string, suffix: string): string {
  // Deliberately namespaced so it can never collide with a real generated
  // id (no real design slug is ever the literal word "pending") — looking
  // this up in the manifest (`manifest.has`) always returns `false`,
  // which is exactly what makes the existing `pending: true` machinery
  // fire below with zero special-casing.
  return `${collectionSlug}/${suffix}`;
}

/** Adapts a `ResolvedTokenMetadata` (custom `traits` plus cosmetic
 * `wear`/`foil`) plus the on-chain-verified rarity into the synthetic
 * `{trait_type, value}[]` attribute list `classifier/normalize.ts`
 * already knows how to sanitize/split — the same adapter shape
 * `pipeline/buildContent.ts`'s `designSampleToAttributes` uses for
 * catalog rows. Exported so `chain/resolveOwnedInstances.ts` builds the
 * IDENTICAL `NormalizedAttributes` this function used when it separately
 * needs to `classify()` a pending design — both paths must normalize the
 * exact same way for `classify()`'s own id computation to agree with
 * `ResolveInstanceResult.definitionId` by construction, never by a
 * forced-id patch after the fact. */
export function toSyntheticAttributes(
  rarity: Rarity,
  metadata: Pick<ResolvedTokenMetadata, "traits" | "wear" | "foil">,
): { trait_type: string; value: string }[] {
  const attributes: { trait_type: string; value: string }[] = [
    { trait_type: "Rarity", value: rarity },
  ];
  if (metadata.wear !== undefined) {
    attributes.push({ trait_type: "Wear", value: metadata.wear });
  }
  if (metadata.foil !== undefined) {
    attributes.push({ trait_type: "Foil", value: metadata.foil });
  }
  for (const trait of metadata.traits) {
    attributes.push({ trait_type: trait.key, value: trait.value });
  }
  return attributes;
}

/**
 * Whether this token classifies rich — the COLLECTION's own registry
 * decision (`richTraitKeys.length > 0`, e.g. `mythic-y2kgames`/
 * `vibe-most-wanted`) OR'd with the per-token signal (`isRichDesign`,
 * which independently catches an `editionOverride` design via its OWN
 * trait value — e.g. `rotten-riches`' 5 real one-of-ones). Deliberately
 * NOT `registryEntry.editionOverride !== undefined` alone at the
 * collection level: `rotten-riches` HAS an `editionOverride` configured
 * but is otherwise a genuinely sparse 1000-design collection — treating
 * "this collection has an editionOverride configured" as "every token in
 * it is rich" would wrongly force all ~995 non-edition rotten-riches
 * tokens down the vendor-identity path they have no need for (verified
 * live: this exact bug produced a 100% round-trip miss rate for
 * rotten-riches before this fix, since `isCollectionOrTokenRich` returned
 * `true` for every token regardless of whether it actually carried the
 * `Edition` trait). `isRichDesign` already checks `hasEditionOverride`
 * per-token, which is the correct, narrower signal.
 *
 * Exported so `chain/resolveOwnedInstances.ts` can `classify()` a pending
 * design with the IDENTICAL rich/sparse decision this function makes
 * below — see `toSyntheticAttributes`'s doc comment for why that
 * identity matters.
 */
export function isCollectionOrTokenRich(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
): boolean {
  const collectionIsRich = registryEntry.richTraitKeys.length > 0;
  return collectionIsRich || isRichDesign(normalized, registryEntry);
}

/**
 * Classifies a verified, resolved token into its full `CardDefinition` —
 * used ONLY for a design that `resolveInstance` found is NOT YET
 * published (a pending id): there is no manifest entry to look up, so
 * this synthesizes the definition the same way `pipeline/buildContent.ts`
 * would once the design eventually gets ingested/observed.
 *
 * Exported (not left as private inlined logic) so every caller that ever
 * needs to build a pending design's `CardDefinition` — `chain/
 * resolveOwnedInstances.ts` (a wallet's own `/api/collection` read) and
 * `apps/match`'s `resolvePending.ts` (the match server's independent
 * re-derivation of a claimed pending card) — normalizes and classifies
 * IDENTICALLY. This is what makes "the client's claimed definitionId
 * equals the server-derived id" a meaningful check rather than two
 * subtly-different reimplementations that could disagree on a real
 * design: both callers pass the SAME `(rarityOnChain, computedMetadataId,
 * metadata, registryEntry)` through this one function.
 *
 * Deliberately takes the same shape `ResolveInstanceInput` does (minus
 * `contractAddress`/`chainId`/`tokenId`/`contentVersion`/`manifest`,
 * which this pure classification step doesn't need) rather than a
 * `ResolveInstanceResult`, so a caller can call this even when it hasn't
 * (or doesn't need to) call `resolveInstance` itself first.
 *
 * `computedMetadataId: undefined` (the `NO_METADATA` pending case — a
 * rich collection's on-chain-tokenURI fallback token, with no vendor
 * identity available at all) never forces the rich path here, even for a
 * collection whose registry says it's rich — there is no id to key a
 * rich `CardDefinition` on. This falls back to a sparse-generic-shaped
 * placeholder instead of throwing; the caller (`chain/
 * resolveOwnedInstances.ts`) OVERWRITES this placeholder's `.id` with
 * `resolveInstance`'s own `pendingSentinelId` afterward regardless (the
 * one case where this function's own id computation can never
 * independently reproduce `resolveInstance`'s result — every other case
 * agrees by construction).
 */
export function classifyResolvedToken(input: {
  rarityOnChain: number;
  computedMetadataId?: string;
  metadata: ResolvedTokenMetadata;
  registryEntry: CollectionRegistryEntry;
}): CardDefinition {
  const rarity = rarityFromOnChainValue(input.rarityOnChain);
  const normalized = normalizeAttributes(
    toSyntheticAttributes(rarity, input.metadata),
  );
  const rich =
    input.computedMetadataId !== undefined &&
    isCollectionOrTokenRich(normalized, input.registryEntry);
  return classify(normalized, input.registryEntry, {
    displayName: input.metadata.name,
    image: input.metadata.imageUrl,
    computedMetadataId: input.computedMetadataId,
    richOverride: rich,
  });
}

/**
 * Pure and synchronous — every network/chain call (the owner listing, the
 * on-chain ownership/rarity verification, the vendor per-token resolved-
 * metadata fetch) is the caller's job (`chain/resolveOwnedInstances.ts`,
 * `apps/match`'s `resolvePending.ts`, `pipeline/roundTrip.ts`'s replay).
 * Returns a discriminated `{ok}` result rather than throwing on malformed
 * input, mirroring `adapters/legacyCards.ts`'s "drop and report, never
 * crash a whole batch over one bad token" posture.
 */
export function resolveInstance(
  input: ResolveInstanceInput,
): ResolveInstanceResult | ResolveInstanceFailure {
  if (!Number.isInteger(input.rarityOnChain)) {
    return {
      ok: false,
      code: "MALFORMED_METADATA",
      reason: `on-chain rarity value is not an integer (got ${input.rarityOnChain})`,
    };
  }
  if (input.rarityOnChain <= 0) {
    return {
      ok: false,
      code: "UNOPENED",
      reason: "on-chain rarity is 0 — not opened/assigned yet",
    };
  }

  let rarity: Rarity;
  try {
    rarity = rarityFromOnChainValue(input.rarityOnChain);
  } catch {
    return {
      ok: false,
      code: "MALFORMED_METADATA",
      reason: `on-chain rarity value ${input.rarityOnChain} has no recognized Rarity mapping`,
    };
  }

  const normalized = normalizeAttributes(
    toSyntheticAttributes(rarity, input.metadata),
  );

  const manifest = input.manifest ?? EMPTY_PUBLISHED_DESIGN_LOOKUP;
  const slug = input.registryEntry.collectionSlug;

  // Ground truth: "the collection's registry entry decides rich vs
  // sparse" for the owned/pending-token path — a rich collection's
  // resolved metadata can legitimately have an empty `traits[]` for a
  // token the vendor hasn't fully described yet, and that must still
  // classify as a Creature of the collection's rich kind, never fall
  // through to the sparse bucket just because this one token's traits
  // are thin. Monotonic with the per-token check: never demotes a design
  // `isRichDesign` already recognizes as rich.
  const rich = isCollectionOrTokenRich(normalized, input.registryEntry);

  let definitionId: string;
  let pendingReason: PendingReason | undefined;
  let resolvedVia: ResolvedVia | undefined;

  if (!rich) {
    definitionId = designKey(normalized, input.registryEntry, { rich: false });
    resolvedVia = "sparse-generic";
  } else if (input.computedMetadataId) {
    definitionId = designKey(normalized, input.registryEntry, {
      displayName: input.metadata.name,
      computedMetadataId: input.computedMetadataId,
      rich: true,
    });
    resolvedVia = "vendor";
  } else {
    // Rich collection, no vendor-resolved identity available at all (the
    // on-chain-tokenURI fallback path) — there is no safe way to name
    // which design this token is.
    definitionId = pendingSentinelId(slug, NO_METADATA_SUFFIX);
    pendingReason = "NO_METADATA";
  }

  const published = manifest.has(definitionId);
  const sourceImageUrl = manifest.getSourceImageUrl(definitionId);
  const image = published
    ? (sourceImageUrl ?? PLACEHOLDER_CARD_IMAGE)
    : PLACEHOLDER_CARD_IMAGE;

  const candidateInstance = {
    contractAddress: input.contractAddress,
    chainId: input.chainId,
    tokenId: input.tokenId,
    definitionId,
    contentVersion: input.contentVersion,
    ...(input.computedMetadataId
      ? { computedMetadataId: input.computedMetadataId }
      : {}),
    ...(normalized.wear ? { wear: normalized.wear } : {}),
    ...(normalized.foil && normalized.foil.toLowerCase() !== "none"
      ? { foil: true }
      : {}),
    instanceArt: {
      image,
      name: input.metadata.name ?? definitionId,
    },
    ...(published ? {} : { pending: true }),
    // Review finding #3 (MAJOR): round-trip the pending reason onto the
    // instance itself (not just this function's own return value) so
    // `apps/web/lib/decks.ts` can see it from a plain `CardInstance` —
    // e.g. after a round trip through `/api/collection`'s JSON response,
    // which only ever carries `CardInstance` objects, not this function's
    // richer `ResolveInstanceResult`.
    ...(pendingReason ? { pendingReason } : {}),
  };

  const result = CardInstanceSchema.safeParse(candidateInstance);
  if (!result.success) {
    return {
      ok: false,
      code: "MALFORMED_METADATA",
      reason: `invalid instance: ${result.error.issues.map((i) => i.message).join("; ")}`,
    };
  }

  return {
    ok: true,
    instance: result.data,
    definitionId,
    ...(pendingReason ? { pendingReason } : {}),
    ...(resolvedVia ? { resolvedVia } : {}),
  };
}
