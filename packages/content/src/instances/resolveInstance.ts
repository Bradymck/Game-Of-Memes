import type { CollectionRegistryEntry } from "../registry/schema";
import type { CardInstance } from "../schema";
import { CardInstanceSchema } from "../schema";
import { PLACEHOLDER_CARD_IMAGE } from "../constants";
import { normalizeAttributes } from "../classifier/normalize";
import { designKey } from "../classifier/designKey";
import { canonicalizeImageUrl, imageUrlHostname } from "../classifier/imageUrl";
import type { PublishedDesignLookup } from "../manifest";
import { EMPTY_PUBLISHED_DESIGN_LOOKUP } from "../manifest";

/**
 * `instances/`: builds a `CardInstance` (a specific owned NFT) from raw
 * tokenURI JSON, per the plan's three-layer split — a `CardInstance`
 * references a `CardDefinition` (the design, produced by
 * `classifier/classify`) by `definitionId`.
 *
 * REWRITTEN (finding NEW-1, BLOCKER — verified live): this used to
 * recompute `definitionId` by calling `designKey` directly on the live
 * tokenURI's own normalized attributes. That's wrong for any RICH
 * collection: a tokenURI carries only the six standard attributes
 * (Rarity, Randomness, Status, Wear, Wear Value, Foil), never a
 * collection's custom traits, so `designKey`/`isRichDesign` always saw a
 * design with zero custom traits and fell through to the SPARSE
 * `"<slug>/<rarity>-generic"` shape — a definition that usually doesn't
 * even exist for a rich collection (verified: 94 of 123 real definitions,
 * every `mythic-y2kgames`/`vibe-most-wanted` token, were unreachable this
 * way).
 *
 * The fix: the manifest's join index (`pipeline/joinIndex.ts`, built once
 * at `content:build` time from the same raw designs the classifier
 * already sees) maps a design's `imageUrl` — which DOES survive onto
 * every live token, byte-identical, as the token's own `image` — back to
 * the `CardDefinition.id` that design classified into. `resolveInstance`
 * consults it as the PRIMARY signal:
 *
 *   1. Canonicalize the token's own image and look it up
 *      (`manifest.matchByImage`). TRUSTED UNCONDITIONALLY when found —
 *      per the verified ground truth ("the image URL matches exactly one
 *      design row") and re-confirmed here: no two designs in any of the 7
 *      real collections ever share a canonical image.
 *   2. If the image doesn't match anything (a real, observed case — see
 *      the `tokenRange`/`Randomness` note below for why this happens),
 *      only a SPARSE collection (`richTraitKeys` empty — every design in
 *      it collapses to one definition per rarity regardless of which
 *      specific raw design a token actually is) may fall back to
 *      computing the generic id directly from the token's own Rarity via
 *      `designKey` — and only once the token's image at least resolves to
 *      a host this collection's own real designs are known to be served
 *      from (`manifest.isKnownImageHost` — "still verify the image
 *      belongs to that collection"). A RICH collection with no image
 *      match resolves as `pending` with `pendingReason:
 *      "NO_DESIGN_MATCH"` — there is no safe fallback for identifying
 *      WHICH specific character/design a token got without its image.
 *
 * DEVIATION FROM THE ORIGINAL FIX RECIPE, WITH EVIDENCE (read before
 * "fixing" this back): the finding also specified a second join key —
 * `tokenRange` interval containment of the token's own `Randomness`
 * value — used as a co-equal signal that must AGREE with the image match
 * (disagreement -> pending). Running this fix for real against live
 * token samples falsified the premise that a token's own `Randomness`
 * value indexes DIRECTLY into its design's declared `tokenRange`: on
 * `mythic-y2kgames` (the one collection where a wrong per-design match is
 * actually visible, since sparse collapsing can't mask it), the image
 * match and the range match AGREED on 0 of 5 real samples, despite that
 * collection's ranges verifiably partitioning `0..999,999` with no
 * gaps/overlaps. Whatever on-chain mechanism actually assigns a design to
 * a minted token, it evidently isn't "look up my own Randomness value in
 * the declared weight table" — so a range hit is NEVER trusted enough to
 * VETO a confirmed image match, and (finding #4(b), below) is trusted as
 * a FALLBACK only behind an additional, independent guard.
 *
 * FINDING #4(b) (MAJOR, verified live): re-running `content:ingest` and
 * probing fresh live tokens surfaced two DISTINCT causes of a real
 * `vibe-most-wanted` image-join miss, not one — (1) the vendor's CDN
 * serves the SAME image at multiple path "variants" and a live token's
 * `image` doesn't reliably carry the same variant the design catalog
 * recorded (fixed for real: `classifier/imageUrl.ts`'s
 * `canonicalizeImageUrl` now drops the variant segment for
 * `imagedelivery.net` URLs), and (2) a design the catalog genuinely
 * doesn't have yet (a brand-new mint the vendor hasn't listed in the
 * all-metadata endpoint at all, even after a fresh ingest) — there is no
 * safe way to resolve (2) from any data this package has, and it
 * correctly stays `pending`. Real tokenURI `name` fields were also
 * checked directly against live data for the "secondary match on
 * token-level name" the finding also specified: every one of the 7 real
 * collections' token AND design names are just `"<collection display
 * name> #<serial>"` with no per-design identity embedded at all (unlike
 * `vibe-most-wanted`'s CUSTOM `name` trait, which — like every custom
 * trait — never survives onto a live token's own attributes to begin
 * with), so a name-based secondary match has no real data to act on for
 * any collection this package has ever ingested; not implemented, to
 * avoid shipping an inert code path with no way to verify it's correct.
 *
 * SECOND DEVIATION, WITH NEW EVIDENCE (read before "fixing" this back
 * too — same posture as the first deviation above, same file): the
 * finding also specified a GUARDED range fallback — accept a
 * Randomness-in-tokenRange hit as a real resolution once its rarity
 * agrees with the token's own on-chain Rarity. Implemented and then
 * DIRECTLY MEASURED against the fresh, widened (finding #4(c)) live
 * samples this same fix run gathered: with the canonicalization fix
 * above already in place (so a real image-match miss is now genuinely
 * "no cataloged design has this image", not a variant artifact), the
 * rarity-guarded range fallback fired for 7 of 15 fresh `mythic-y2kgames`
 * tokens and 9 of 15 fresh `vibe-most-wanted` tokens — roughly HALF of
 * every live sample in both rich collections — and NONE of those 16
 * range-selected designs could be independently cross-checked against
 * any raw design row (the round-trip gate's own name cross-check
 * reported "cannot cross-check name" for every one; see `__tests__/
 * roundTrip.test.ts`). Combined with the 0-of-5 disagreement already
 * documented above, this is now strong, repeated, live evidence that
 * whatever assigns a design to a minted token doesn't correspond to
 * "index my own Randomness into the declared tokenRange table" at ALL —
 * a rarity match this common (14 Common designs alone in `mythic-
 * y2kgames`'s 40) is easily explained by coincidence, not correctness.
 * SHIPPING this as a real (non-`pending`) resolution would silently hand
 * roughly half of both rich collections' players a card with the wrong
 * name/keywords/effects while reporting it as cleanly resolved — worse
 * than the honest `pending` it replaces.
 *
 * The guard is therefore kept as a DIAGNOSTIC ONLY: a rarity-agreeing
 * range candidate is computed and reported (`PendingReason` gains
 * `RANGE_CANDIDATE_UNVERIFIED`, distinct from a plain `NO_DESIGN_MATCH`,
 * and `pipeline/probeLive.ts` breaks it out as its own bucket) but NEVER
 * used as `definitionId` — the instance still resolves `pending` exactly
 * as it did before this fix existed. Revisiting this requires
 * understanding the REAL on-chain assignment mechanism first, not a
 * different guard on the same disproven signal.
 *
 * Per the plan's "Art" rule ("the game renders only images pinned into a
 * published content snapshot ... `pending` cards render placeholder art
 * until the next publish. No third-party image URL is ever rendered live
 * to an opponent."), the NFT's own raw tokenURI `image` field is
 * deliberately NEVER used as `instanceArt.image` — only the manifest's
 * recorded source image URL (once published) or the shared placeholder;
 * the raw image is read ONLY as a join-index lookup key, never surfaced.
 *
 * HONESTY NOTE (finding #6, unchanged by this rewrite): "the manifest's
 * recorded source image URL" is NOT pinned art — see `manifest.ts`'s own
 * doc comments. True asset re-hosting is Phase 6, tracked in `STATE.md`.
 */

export interface RawTokenMetadata {
  name?: unknown;
  image?: unknown;
  imageUrl?: unknown;
  attributes?: unknown;
}

export interface ResolveInstanceInput {
  rawTokenUriJson: unknown;
  contractAddress: string;
  chainId: 8453;
  tokenId: string;
  registryEntry: CollectionRegistryEntry;
  contentVersion: string;
  /** What's currently published — controls `pending`/pinned art AND is
   * the join index's own source of truth. Defaults to "nothing published
   * yet" so a caller who hasn't run `content:build`/`content:publish`
   * still gets a valid (all-placeholder, all-`pending`) result instead of
   * a required argument they don't have yet. */
  manifest?: PublishedDesignLookup;
}

/** Why an otherwise-valid, opened token resolved to a `pending` instance
 * with NO real definition behind it — distinct from the pre-existing,
 * unlabeled `pending` meaning ("this real definitionId just isn't in the
 * published manifest yet"), which leaves `pendingReason` unset.
 * `NO_DESIGN_MATCH` — no image match and no (rarity-agreeing) range
 * candidate either. `RANGE_CANDIDATE_UNVERIFIED` (finding #4(b)'s second
 * deviation, see this file's header comment) — a range candidate WAS
 * found and its rarity DID agree, but live measurement showed that
 * signal alone is right well under half the time, so it's surfaced
 * separately rather than silently trusted; `pipeline/probeLive.ts` and
 * `resolveOwnedInstances`'s `dropped[]` can both tell this apart from a
 * true no-match. */
export type PendingReason = "NO_DESIGN_MATCH" | "RANGE_CANDIDATE_UNVERIFIED";

/** Finding #4(a): which signal actually resolved this instance's
 * `definitionId` — surfaced so `pipeline/probeLive.ts`'s live coverage
 * report (and any future observability) can break down resolution by
 * mechanism instead of only pass/fail. `"image"` — the join index's
 * canonical-image match (the primary, most-trusted signal). `"sparse-
 * generic"` — a sparse collection's own deterministic rarity-generic id
 * (always correct by construction, no join needed). There is no
 * `"range"` member: finding #4(b)'s range fallback never becomes a real
 * resolution — see `PendingReason.RANGE_CANDIDATE_UNVERIFIED` above. */
export type ResolvedVia = "image" | "sparse-generic";

export interface ResolveInstanceResult {
  ok: true;
  instance: CardInstance;
  definitionId: string;
  /** Set only for the NEW-1 join-index failure mode described above —
   * absent for every other resolution, including the pre-existing
   * "correctly resolved, just not published yet" pending case. */
  pendingReason?: PendingReason;
  /** Absent when `pendingReason` is set (a pending sentinel id was never
   * "resolved via" anything). */
  resolvedVia?: ResolvedVia;
}

/** Finding NEW-4: `resolveInstance` no longer collapses every rejection
 * into one untyped string reason — a caller (and `resolveOwnedInstances`,
 * which forwards this into `DroppedOwnedItem`) can now tell "this is a
 * normal, expected not-yet-revealed pack" (`UNOPENED`) apart from "this
 * metadata is actually malformed" (`NO_RARITY`/`MALFORMED_METADATA`). */
export type ResolveInstanceFailureCode =
  "UNOPENED" | "NO_RARITY" | "MALFORMED_METADATA";

export interface ResolveInstanceFailure {
  ok: false;
  code: ResolveInstanceFailureCode;
  reason: string;
}

const NO_DESIGN_MATCH_SUFFIX = "pending-no-design-match";

function pendingSentinelId(collectionSlug: string, suffix: string): string {
  // Deliberately namespaced so it can never collide with a real generated
  // id (no real design slug is ever the literal word "pending") — looking
  // this up in the manifest (`manifest.has`) always returns `false`,
  // which is exactly what makes the existing `pending: true` machinery
  // fire below with zero special-casing.
  return `${collectionSlug}/${suffix}`;
}

function extractRawImage(meta: RawTokenMetadata): string | undefined {
  if (typeof meta.image === "string" && meta.image.length > 0) {
    return meta.image;
  }
  // Defensive: some tokenURI responses may carry only one of the two
  // (verified live that both are present and identical on every real
  // sample fetched during this fix, but the schema for either field is
  // optional upstream).
  if (typeof meta.imageUrl === "string" && meta.imageUrl.length > 0) {
    return meta.imageUrl;
  }
  return undefined;
}

/**
 * Pure (no fetch — `rawTokenUriJson` is already-fetched tokenURI JSON) and
 * synchronous. Returns a discriminated `{ok}` result rather than throwing
 * on malformed metadata, mirroring `adapters/legacyCards.ts`'s "drop and
 * report, never crash a whole batch over one bad token" posture — a
 * caller resolving hundreds of tokens for a wallet must be able to
 * collect every failure and still return the rest.
 */
export function resolveInstance(
  input: ResolveInstanceInput,
): ResolveInstanceResult | ResolveInstanceFailure {
  const raw = input.rawTokenUriJson;
  if (typeof raw !== "object" || raw === null) {
    return {
      ok: false,
      code: "MALFORMED_METADATA",
      reason: "tokenURI JSON is not an object",
    };
  }
  const meta = raw as RawTokenMetadata;
  const normalized = normalizeAttributes(
    Array.isArray(meta.attributes) ? meta.attributes : undefined,
  );

  // Finding NEW-4: reject an unopened pack explicitly, BEFORE it ever
  // reaches the join index. This matters more than it looks: an unopened
  // token's `Randomness` is `0` (verified live), which — once the join
  // index's range matching exists at all — would otherwise silently match
  // whatever real design happens to occupy weight `0` in this collection,
  // producing a fabricated "resolved" card for a pack nobody has opened.
  if (normalized.rarityRaw === "unopened") {
    return {
      ok: false,
      code: "UNOPENED",
      reason: 'token Rarity is "Unopened" — not a playable card yet',
    };
  }
  if (!normalized.rarity) {
    return {
      ok: false,
      code: "NO_RARITY",
      reason: "tokenURI metadata has no recognized Rarity attribute",
    };
  }

  const displayName = typeof meta.name === "string" ? meta.name : undefined;
  const manifest = input.manifest ?? EMPTY_PUBLISHED_DESIGN_LOOKUP;
  const slug = input.registryEntry.collectionSlug;

  const rawImage = extractRawImage(meta);
  const canonicalImage = rawImage ? canonicalizeImageUrl(rawImage) : undefined;

  const imageMatch = canonicalImage
    ? manifest.matchByImage(slug, canonicalImage)
    : undefined;

  let definitionId: string;
  let pendingReason: PendingReason | undefined;
  let resolvedVia: ResolvedVia | undefined;

  if (imageMatch) {
    // Trusted unconditionally when found — see this file's own doc
    // comment for the live-data evidence behind NOT also gating this on
    // a Randomness/tokenRange agreement check.
    definitionId = imageMatch;
    resolvedVia = "image";
  } else {
    // No image match. Only a sparse collection may fall back to its own
    // rarity-generic id — and only once the token's image at least looks
    // like it came from this collection's real vendor host (defends
    // against a malformed/hostile tokenURI response whose image doesn't
    // match ANY known design, riding a plausible Rarity string into a
    // fabricated match).
    const isSparseCollection = input.registryEntry.richTraitKeys.length === 0;
    const host = canonicalImage ? imageUrlHostname(canonicalImage) : undefined;
    const hostVerified =
      host !== undefined && manifest.isKnownImageHost(slug, host);

    if (isSparseCollection && hostVerified) {
      definitionId = designKey(normalized, input.registryEntry, displayName);
      resolvedVia = "sparse-generic";
    } else {
      // Finding #4(b), SECOND DEVIATION (see this file's header comment
      // for the live measurement behind this): a rarity-agreeing range
      // candidate is still computed — it's genuine, useful diagnostic
      // signal — but is deliberately NEVER promoted to a real
      // `definitionId`. Direct measurement against fresh live samples
      // showed it agrees with a verified image match well under half the
      // time even after this guard, which makes it actively less
      // trustworthy than the honest `pending` it would otherwise
      // replace.
      const rangeCandidate =
        !isSparseCollection &&
        normalized.randomness !== undefined &&
        manifest.isRangeIndexTrusted(slug)
          ? manifest.matchByRandomness(slug, normalized.randomness)
          : undefined;
      const rangeCandidateRarity = rangeCandidate
        ? manifest.getRarity(rangeCandidate)
        : undefined;
      const rangeCandidateRarityAgrees =
        rangeCandidate !== undefined &&
        rangeCandidateRarity === normalized.rarity;

      definitionId = pendingSentinelId(slug, NO_DESIGN_MATCH_SUFFIX);
      pendingReason = rangeCandidateRarityAgrees
        ? "RANGE_CANDIDATE_UNVERIFIED"
        : "NO_DESIGN_MATCH";
    }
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
    ...(normalized.wear ? { wear: normalized.wear } : {}),
    ...(normalized.foil && normalized.foil.toLowerCase() !== "none"
      ? { foil: true }
      : {}),
    instanceArt: {
      image,
      name: displayName ?? definitionId,
    },
    ...(published ? {} : { pending: true }),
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
