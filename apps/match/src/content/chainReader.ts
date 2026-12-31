/**
 * The real, network-backed `ChainReader` (`@gom/content`'s
 * `chain/types.ts`) `resolvePending.ts` uses to independently verify a
 * seat's ownership claim over a pending card's token — same shape and
 * same `PACK_ABI` `apps/web/lib/server/chainReader.ts` already uses for
 * `/api/collection`'s owned-token resolution, ported here since the
 * Cloudflare Workers runtime can't import a Next.js server module.
 *
 * RPC endpoint: `GOM_BASE_RPC_URL` (Worker secret/var — see
 * `apps/match/README.md`'s secrets table) if set, else Base's public RPC
 * (`https://mainnet.base.org`) — same fallback posture `apps/web`'s
 * reader already documents. `viem`'s `http()` transport is fetch-based,
 * so it works unmodified in the Workers runtime.
 */
import { createPublicClient, http, type Address } from "viem";
import { base } from "viem/chains";
import { PACK_ABI, type ChainReader } from "@gom/content";

const PUBLIC_BASE_RPC = "https://mainnet.base.org";

function getClient(rpcUrl: string | undefined) {
  return createPublicClient({
    chain: base,
    transport: http(rpcUrl || PUBLIC_BASE_RPC),
  });
}

async function multicallAllowFailure<T>(
  rpcUrl: string | undefined,
  contractAddress: string,
  functionName: "ownerOf" | "getTokenRarity",
  tokenIds: string[],
): Promise<(T | null)[]> {
  if (tokenIds.length === 0) return [];
  const results = await getClient(rpcUrl).multicall({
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

export function createViemChainReader(rpcUrl: string | undefined): ChainReader {
  return {
    async getOwners(contractAddress, tokenIds) {
      return multicallAllowFailure<string>(
        rpcUrl,
        contractAddress,
        "ownerOf",
        tokenIds,
      );
    },
    async getRarities(contractAddress, tokenIds) {
      const results = await multicallAllowFailure<[number, bigint]>(
        rpcUrl,
        contractAddress,
        "getTokenRarity",
        tokenIds,
      );
      return results.map((r) => (r ? Number(r[0]) : null));
    },
    async getTokenURIs() {
      // `resolvePending.ts` never needs the on-chain-tokenURI fallback —
      // it always has a vendor-resolved `computedMetadataId` (fetched
      // separately) or fails closed; implemented only to satisfy the
      // shared `ChainReader` interface.
      throw new Error(
        "createViemChainReader: getTokenURIs is not used by apps/match's resolvePending flow",
      );
    },
  };
}
