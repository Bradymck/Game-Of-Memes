import type { CollectionRegistryEntry } from "../registry/schema";
import type { CardInstance } from "../schema";
import { CardInstanceSchema } from "../schema";
import { PLACEHOLDER_CARD_IMAGE } from "../constants";
import { normalizeAttributes } from "../classifier/normalize";
import { designKey } from "../classifier/designKey";
import type { PublishedDesignLookup } from "../manifest";
import { EMPTY_PUBLISHED_DESIGN_LOOKUP } from "../manifest";

/**
 * `instances/`: builds a `CardInstance` (a specific owned NFT) from raw
 * tokenURI JSON, per the plan's three-layer split — a `CardInstance`
 * references a `CardDefinition` (the design, produced by
 * `classifier/classify`) by `definitionId` but never re-derives it; the
 * SAME `designKey` function the classifier uses computes the id here too,
 * so an instance's `definitionId` and the design's own `id` are
 * guaranteed to agree without either module importing the other's output.
 *
 * Per the plan's "Art" rule ("the game renders only images pinned into a
 * published content snapshot ... `pending` cards render placeholder art
 * until the next publish. No third-party image URL is ever rendered live
 * to an opponent."), the NFT's own raw tokenURI `image` field is
 * deliberately NEVER used as `instanceArt.image` here — only the
 * manifest's pinned image (once published) or the shared placeholder.
 * `pipeline/ingest.ts`/`build.ts` are the only places the raw image URL is
 * read at all, when deciding what to pin.
 */

export interface RawTokenMetadata {
  name?: unknown;
  image?: unknown;
  attributes?: unknown;
}

export interface ResolveInstanceInput {
  rawTokenUriJson: unknown;
  contractAddress: string;
  chainId: 8453;
  tokenId: string;
  registryEntry: CollectionRegistryEntry;
  contentVersion: string;
  /** What's currently published — controls `pending`/pinned art. Defaults
   * to "nothing published yet" so a caller who hasn't run `content:publish`
   * still gets a valid (all-placeholder, all-`pending`) result instead of
   * a required argument they don't have yet. */
  manifest?: PublishedDesignLookup;
}

export interface ResolveInstanceResult {
  ok: true;
  instance: CardInstance;
  definitionId: string;
}

export interface ResolveInstanceFailure {
  ok: false;
  reason: string;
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
    return { ok: false, reason: "tokenURI JSON is not an object" };
  }
  const meta = raw as RawTokenMetadata;
  const normalized = normalizeAttributes(
    Array.isArray(meta.attributes) ? meta.attributes : undefined,
  );

  if (!normalized.rarity) {
    return {
      ok: false,
      reason: "tokenURI metadata has no recognized Rarity attribute",
    };
  }

  const displayName = typeof meta.name === "string" ? meta.name : undefined;
  const definitionId = designKey(normalized, input.registryEntry, displayName);

  const manifest = input.manifest ?? EMPTY_PUBLISHED_DESIGN_LOOKUP;
  const published = manifest.has(definitionId);
  const pinnedImage = manifest.getPinnedImage(definitionId);
  const image = published
    ? (pinnedImage ?? PLACEHOLDER_CARD_IMAGE)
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
      reason: `invalid instance: ${result.error.issues.map((i) => i.message).join("; ")}`,
    };
  }

  return { ok: true, instance: result.data, definitionId };
}
