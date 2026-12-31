export {
  ipfsToHttp,
  ipfsGatewayCandidates,
  fetchIpfsJson,
  IPFS_GATEWAYS,
} from "./ipfs";
export type { FetchIpfsJsonOptions } from "./ipfs";
export type {
  WieldOwnedItem,
  WieldOwnerPage,
  WieldOwnerFetch,
  ChainReader,
  MetadataFetch,
} from "./types";
export { resolveOwnedInstances } from "./resolveOwnedInstances";
export type {
  ResolveOwnedInstancesInput,
  ResolveOwnedInstancesResult,
  DroppedOwnedItem,
} from "./resolveOwnedInstances";

/**
 * The real on-chain ABI `apps/web/app/api/cards/route.ts` calls today
 * (`ownerOf`, `getTokenRarity`, `tokenURI`) — exported so a real
 * `ChainReader` implementation (stage 2b's `/api/collection`, or a future
 * `pipeline/ingest.ts`) can build its `viem` multicall against the exact
 * same ABI this package's own tests assume, without redeclaring it.
 * Plain data (`as const`), not a `viem`-typed value, so this file needs no
 * `viem` import — a caller wires it into `viem`'s `multicall`/
 * `readContract` themselves.
 */
export const PACK_ABI = [
  {
    name: "ownerOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [{ type: "address" }],
  },
  {
    name: "getTokenRarity",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [
      { name: "rarity", type: "uint8" },
      { name: "randomValue", type: "uint256" },
    ],
  },
  {
    name: "tokenURI",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [{ type: "string" }],
  },
] as const;
