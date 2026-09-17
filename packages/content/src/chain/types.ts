/**
 * The injected interfaces `resolveOwnedInstances` depends on instead of
 * calling `fetch`/a real chain client itself — per the HARD RULE "behind
 * injected fetch/chain interfaces so tests run offline with fixtures."
 * A real caller (a future `pipeline/ingest.ts`-style script, or stage 2b's
 * `/api/collection` route) implements these against the Wield HTTP API
 * and a real `viem` `PublicClient`'s `multicall`; `__tests__/` implements
 * them against small in-memory fixtures — nothing in `resolveOwnedInstances`
 * itself imports `viem` or calls the global `fetch`.
 */

export interface WieldOwnedItem {
  contractAddress: string;
  tokenId: string;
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
  getTokenURIs(
    contractAddress: string,
    tokenIds: string[],
  ): Promise<(string | null)[]>;
}

/**
 * Fetches and parses one tokenURI's JSON metadata. The caller's real
 * implementation is responsible for applying `ipfsToHttp` (or not — a
 * Wield-hosted `https://` tokenURI needs no mapping) and for its own
 * timeout (per the plan's "tokenURI fetch ... with a timeout"); this
 * package only defines the shape it needs back.
 */
export type MetadataFetch = (tokenUri: string) => Promise<unknown>;
