import type { ResolvedTokenMetadata } from "../instances/resolveInstance";

/**
 * The injected interfaces `resolveOwnedInstances` depends on instead of
 * calling `fetch`/a real chain client itself — per the HARD RULE "behind
 * injected fetch/chain interfaces so tests run offline with fixtures."
 * A real caller (`apps/web/lib/server/wieldClient.ts`,
 * `apps/web/lib/server/chainReader.ts`) implements these against the
 * Wield HTTP API and a real `viem` `PublicClient`'s `multicall`;
 * `__tests__/` implements them against small in-memory fixtures —
 * nothing in `resolveOwnedInstances` itself imports `viem` or calls the
 * global `fetch`.
 */

export interface WieldOwnedItem {
  contractAddress: string;
  tokenId: string;
  /**
   * Phase 2c: the owner listing (`GET /vibe/boosterbox/owner/{owner}
   * ?chainId=8453&includeMetadata=true`) carries the vendor's own
   * resolved design identity directly on every `boxes[]` item once it has
   * progressed past "minted" (unopened) — verified live against a real
   * holder. `undefined` only for an item the real `wieldFetch` couldn't
   * get resolved metadata for (an unopened token — filtered out by the
   * on-chain rarity check before this ever matters — or a genuinely
   * malformed upstream row); `resolveOwnedInstances` falls back to the
   * on-chain tokenURI for that one item (see this file's header and
   * `resolveOwnedInstances.ts`'s own doc comment on the fallback).
   */
  computedMetadataId?: string;
  /** The vendor's own resolved metadata for this token — present iff
   * `computedMetadataId` is. */
  metadata?: ResolvedTokenMetadata;
}

export interface WieldOwnerPage {
  items: WieldOwnedItem[];
  /** Present iff there's another page — `resolveOwnedInstances` keeps
   * calling `fetchOwnedByWield` with this cursor until it's `undefined`,
   * per the plan's "cursor-paginated ... today's `limit=200` silently
   * truncates" fix. */
  nextCursor?: string;
}

/** One page of a wallet's owned tokens from the Wield boosterbox owner
 * listing (`GET /vibe/boosterbox/owner/{owner}`), cursor-paginated. */
export type WieldOwnerFetch = (
  owner: string,
  cursor: string | undefined,
) => Promise<WieldOwnerPage>;

/**
 * The on-chain reads `resolveOwnedInstances` needs, batched per contract.
 * A `null` at a given index means "that specific call failed/reverted"
 * (mirrors `route.ts`'s `allowFailure: true` multicall usage) — the
 * caller drops that one token and reports why, rather than failing the
 * whole batch.
 */
export interface ChainReader {
  getOwners(
    contractAddress: string,
    tokenIds: string[],
  ): Promise<(string | null)[]>;
  /** On-chain `getTokenRarity()`'s rarity component only (1-5, or 0 for
   * unopened) — the random-value half of that call's return isn't needed
   * anywhere in this package. */
  getRarities(
    contractAddress: string,
    tokenIds: string[],
  ): Promise<(number | null)[]>;
  /**
   * FALLBACK ONLY (Phase 2c): called only for a token whose owner-listing
   * item lacked `computedMetadataId`/resolved `metadata` — the common
   * case (every opened token via a real, `includeMetadata=true` owner
   * fetch) never reaches this. See `resolveOwnedInstances.ts`'s header
   * comment.
   */
  getTokenURIs(
    contractAddress: string,
    tokenIds: string[],
  ): Promise<(string | null)[]>;
}

/**
 * FALLBACK ONLY (Phase 2c — see `ChainReader.getTokenURIs`'s doc comment):
 * fetches and parses one tokenURI's JSON metadata. The caller's real
 * implementation is responsible for applying `ipfsToHttp` (or not — a
 * Wield-hosted `https://` tokenURI needs no mapping) and for its own
 * timeout; this package only defines the shape it needs back.
 */
export type MetadataFetch = (tokenUri: string) => Promise<unknown>;
