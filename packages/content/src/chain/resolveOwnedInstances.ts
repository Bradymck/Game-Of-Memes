import type { CardDefinition } from "@gom/engine";
import type { CardInstance } from "../schema";
import type { CollectionRegistryEntry } from "../registry/schema";
import { isClassifiable } from "../registry/policy";
import { normalizeAttributes } from "../classifier/normalize";
import { classify } from "../classifier/classify";
import type { PublishedDesignLookup } from "../manifest";
import {
  resolveInstance,
  type RawTokenMetadata,
} from "../instances/resolveInstance";
import { ipfsToHttp } from "./ipfs";
import type { ChainReader, MetadataFetch, WieldOwnerFetch } from "./types";

/**
 * Ports `apps/web/app/api/cards/route.ts`'s ownership-verification logic
 * (Wield owner listing -> on-chain `ownerOf`+`getTokenRarity` multicall ->
 * on-chain `tokenURI` -> metadata fetch) into `packages/content`, per the
 * plan's "one read path" rule: stage 2b's `/api/collection` calls THIS
 * function instead of re-implementing any of it. Differences from
 * today's route, both explicit fixes named in the plan:
 *   - No `limit=200` cap — pages until `wieldFetch` returns no
 *     `nextCursor`.
 *   - Every returned token is run through the FULL classifier (not just
 *     the legacy Creature-only adapter), producing both `instances` and
 *     `definitions`.
 */

export interface ResolveOwnedInstancesInput {
  owner: string;
  wieldFetch: WieldOwnerFetch;
  chain: ChainReader;
  metadataFetch: MetadataFetch;
  registry: readonly CollectionRegistryEntry[];
  contentVersion: string;
  manifest?: PublishedDesignLookup;
}

export interface DroppedOwnedItem {
  contractAddress: string;
  tokenId: string;
  reason: string;
}

export interface ResolveOwnedInstancesResult {
  instances: CardInstance[];
  definitions: CardDefinition[];
  dropped: DroppedOwnedItem[];
}

async function fetchAllOwnedItems(
  owner: string,
  wieldFetch: WieldOwnerFetch,
): Promise<{ contractAddress: string; tokenId: string }[]> {
  const all: { contractAddress: string; tokenId: string }[] = [];
  let cursor: string | undefined;
  // No iteration cap — a genuinely pathological upstream (a cursor that
  // never terminates) is a Wield-side bug, not something this function
  // should paper over with a silent truncation reintroducing the exact
  // `limit=200` bug this rewrite fixes.
  for (;;) {
    const page = await wieldFetch(owner, cursor);
    all.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return all;
}

function groupByContract<T extends { contractAddress: string }>(
  items: T[],
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = item.contractAddress.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export async function resolveOwnedInstances(
  input: ResolveOwnedInstancesInput,
): Promise<ResolveOwnedInstancesResult> {
  const instances: CardInstance[] = [];
  const dropped: DroppedOwnedItem[] = [];
  const definitionsById = new Map<string, CardDefinition>();

  const ownedItems = await fetchAllOwnedItems(input.owner, input.wieldFetch);
  const byContract = groupByContract(ownedItems);
  const registryByAddress = new Map(
    input.registry.map((entry) => [entry.contractAddress.toLowerCase(), entry]),
  );

  for (const [contractAddressLower, items] of byContract) {
    const registryEntry = registryByAddress.get(contractAddressLower);
    if (!registryEntry || !isClassifiable(registryEntry.policy)) {
      for (const item of items) {
        dropped.push({
          contractAddress: item.contractAddress,
          tokenId: item.tokenId,
          reason: registryEntry
            ? `collection policy is "${registryEntry.policy}" (blocked)`
            : "contract is not in the collection registry",
        });
      }
      continue;
    }

    const contractAddress = registryEntry.contractAddress;
    const tokenIds = items.map((item) => item.tokenId);

    const [owners, rarities] = await Promise.all([
      input.chain.getOwners(contractAddress, tokenIds),
      input.chain.getRarities(contractAddress, tokenIds),
    ]);

    const verifiedTokenIds: string[] = [];
    for (let i = 0; i < tokenIds.length; i++) {
      const tokenId = tokenIds[i]!;
      const owner = owners[i];
      const rarity = rarities[i];

      if (owner === null || owner === undefined) {
        dropped.push({
          contractAddress,
          tokenId,
          reason: "ownerOf call failed",
        });
        continue;
      }
      if (owner.toLowerCase() !== input.owner.toLowerCase()) {
        dropped.push({
          contractAddress,
          tokenId,
          reason: "not owned by this wallet",
        });
        continue;
      }
      // rarity 0 (or a failed call) means unopened/unverified — skip, per
      // the plan's "skip unopened rarity 0" rule.
      if (!rarity || rarity <= 0) {
        dropped.push({
          contractAddress,
          tokenId,
          reason: "unopened (on-chain rarity 0)",
        });
        continue;
      }
      verifiedTokenIds.push(tokenId);
    }

    if (verifiedTokenIds.length === 0) continue;

    const tokenUris = await input.chain.getTokenURIs(
      contractAddress,
      verifiedTokenIds,
    );

    for (let i = 0; i < verifiedTokenIds.length; i++) {
      const tokenId = verifiedTokenIds[i]!;
      const tokenUri = tokenUris[i];
      if (!tokenUri) {
        dropped.push({
          contractAddress,
          tokenId,
          reason: "tokenURI call failed",
        });
        continue;
      }

      let metadata: unknown;
      try {
        metadata = await input.metadataFetch(ipfsToHttp(tokenUri));
      } catch (error) {
        dropped.push({
          contractAddress,
          tokenId,
          reason: `metadata fetch failed: ${String(error)}`,
        });
        continue;
      }

      const result = resolveInstance({
        rawTokenUriJson: metadata,
        contractAddress,
        chainId: 8453,
        tokenId,
        registryEntry,
        contentVersion: input.contentVersion,
        manifest: input.manifest,
      });

      if (!result.ok) {
        dropped.push({ contractAddress, tokenId, reason: result.reason });
        continue;
      }

      instances.push(result.instance);

      if (!definitionsById.has(result.definitionId)) {
        const meta = metadata as RawTokenMetadata;
        const normalized = normalizeAttributes(
          Array.isArray(meta.attributes) ? meta.attributes : undefined,
        );
        const displayName =
          typeof meta.name === "string" ? meta.name : undefined;
        const image = typeof meta.image === "string" ? meta.image : undefined;
        definitionsById.set(
          result.definitionId,
          classify(normalized, registryEntry, { displayName, image }),
        );
      }
    }
  }

  return { instances, definitions: [...definitionsById.values()], dropped };
}
