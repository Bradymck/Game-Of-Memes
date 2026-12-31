/**
 * The real `ChainReader` (`@gom/content`'s `chain/types.ts`) `/api/
 * collection` hands to `resolveOwnedInstances` — server-only, never
 * imported from a client component. Batches every call per contract via
 * viem's `multicall` against the exact same `PACK_ABI` `packages/content`
 * already exports (the one real ABI every caller of this endpoint agrees
 * on, replacing the copy `app/api/cards/route.ts` used to declare by
 * hand).
 *
 * RPC endpoint (env names, documented per this stage's HARD RULE against
 * touching `.env*` files directly):
 *   - `ALCHEMY_API_KEY` (server-only, NEVER `NEXT_PUBLIC_`-prefixed) — if
 *     set, reads go through
 *     `https://base-mainnet.g.alchemy.com/v2/<key>`. This is a
 *     DIFFERENT variable from the pre-existing, client-visible
 *     `NEXT_PUBLIC_ALCHEMY_API_KEY` (only ever read by the dead
 *     indexer modules this stage deletes) — a billing-relevant RPC key
 *     for a route real players hit on every wallet connect has no
 *     business being in the client bundle (`credentials.md`'s
 *     NEXT_PUBLIC_ rule).
 *   - Falls back to Base's public RPC (`https://mainnet.base.org`,
 *     the same endpoint `app/api/cards/route.ts` used unconditionally)
 *     when unset — slower and rate-limited, but the route still works
 *     end to end with zero required config, same posture this repo's
 *     README already documents for every other optional key.
 */
import { createPublicClient, http, type Address } from "viem";
import { base } from "viem/chains";
import { PACK_ABI, type ChainReader } from "@gom/content";

const PUBLIC_BASE_RPC = "https://mainnet.base.org";

function resolveRpcUrl(): string {
  const alchemyKey = process.env.ALCHEMY_API_KEY;
  if (alchemyKey) {
    return `https://base-mainnet.g.alchemy.com/v2/${alchemyKey}`;
  }
  return PUBLIC_BASE_RPC;
}

/**
 * Builds a fresh client per call rather than memoizing one in a
 * module-level, explicitly-typed variable — this monorepo's pnpm store
 * resolves more than one physical copy of `viem` (a real, pre-existing
 * duplication: `pnpm why viem -r` shows two `viem@2.56.6` installs
 * differing only in which `zod` peer they were built against), which
 * makes `tsc` reject a named `PublicClient`/`ReturnType<typeof
 * createPublicClient>` variable as "two different types with this name
 * exist, but they are unrelated" once compared against itself across
 * calls. `app/api/cards/route.ts` (the route this module replaces)
 * sidesteps the exact same issue the exact same way: construct inline,
 * use immediately, never store a cross-call-typed reference. `http()`'s
 * transport doesn't open a connection at construction time, so building
 * one per call costs nothing beyond an object allocation.
 */
function getClient() {
  return createPublicClient({
    chain: base,
    transport: http(resolveRpcUrl()),
  });
}

async function multicallAllowFailure<T>(
  contractAddress: string,
  functionName: "ownerOf" | "getTokenRarity" | "tokenURI",
  tokenIds: string[],
): Promise<(T | null)[]> {
  if (tokenIds.length === 0) return [];
  const results = await getClient().multicall({
    contracts: tokenIds.map((tokenId) => ({
      address: contractAddress as Address,
      abi: PACK_ABI,
      functionName,
      args: [BigInt(tokenId)],
    })),
    allowFailure: true,
  });
  return results.map((r) => (r.status === "success" ? (r.result as T) : null));
}

/**
 * The real, network-backed `ChainReader` — `/api/collection`'s handler
 * injects this in production and a small in-memory fake in tests, per
 * the HARD RULE that this stage's wallet-collection path is unit-tested
 * with injected fakes, never a real chain call.
 */
export function createViemChainReader(): ChainReader {
  return {
    async getOwners(contractAddress, tokenIds) {
      return multicallAllowFailure<string>(
        contractAddress,
        "ownerOf",
        tokenIds,
      );
    },
    async getRarities(contractAddress, tokenIds) {
      const results = await multicallAllowFailure<[number, bigint]>(
        contractAddress,
        "getTokenRarity",
        tokenIds,
      );
      return results.map((r) => (r ? Number(r[0]) : null));
    },
    async getTokenURIs(contractAddress, tokenIds) {
      return multicallAllowFailure<string>(
        contractAddress,
        "tokenURI",
        tokenIds,
      );
    },
  };
}
