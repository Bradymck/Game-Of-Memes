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
  /** Finding NEW-4: forwarded from `resolveInstance`'s own
   * `ResolveInstanceFailureCode` when the drop came from there (e.g.
   * `"UNOPENED"` for a token whose tokenURI itself still says
   * Rarity="Unopened" despite passing the earlier on-chain-rarity check
   * below) — absent for a drop this function decides on its own (a failed
   * `ownerOf`/pagination truncation/etc, which predate `resolveInstance`
   * ever running and have no such code). */
  code?: string;
}

export interface ResolveOwnedInstancesResult {
  instances: CardInstance[];
  definitions: CardDefinition[];
  dropped: DroppedOwnedItem[];
}

/**
 * Finding #9: the previous unbounded `for (;;)` loop here traded one bug
 * (the legacy route's `limit=200` silent truncation) for a worse one — a
 * pathological or buggy upstream `nextCursor` (one that never returns
 * `undefined`, or cycles back to a cursor already seen) hangs this
 * function forever, with no way for a caller to even detect it's stuck.
 * `MAX_OWNED_ITEMS_PAGES` bounds the damage a bad cursor can do (50 pages
 * is generously above any real wallet's collection size at today's
 * `WieldOwnerPage` sizes) and `seenCursors` catches a REPEATING cursor
 * (a cycle) even within that cap. Either condition is reported via
 * `truncated: true` rather than silently returning a partial list — the
 * caller (`resolveOwnedInstances` below) surfaces this in `dropped` so a
 * wallet with a truncated read sees WHY its collection looks short
 * instead of a script that occasionally hangs with no explanation.
 */
const MAX_OWNED_ITEMS_PAGES = 50;

interface FetchAllOwnedItemsResult {
  items: { contractAddress: string; tokenId: string }[];
  truncated: boolean;
  pagesFetched: number;
}

async function fetchAllOwnedItems(
  owner: string,
  wieldFetch: WieldOwnerFetch,
): Promise<FetchAllOwnedItemsResult> {
  const all: { contractAddress: string; tokenId: string }[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let truncated = false;
  let pagesFetched = 0;

  for (;;) {
    pagesFetched++;
    const page = await wieldFetch(owner, cursor);
    all.push(...page.items);
    if (!page.nextCursor) break;
    if (
      seenCursors.has(page.nextCursor) ||
      pagesFetched >= MAX_OWNED_ITEMS_PAGES
    ) {
      truncated = true;
      break;
    }
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  return { items: all, truncated, pagesFetched };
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

  const ownedItemsResult = await fetchAllOwnedItems(
    input.owner,
    input.wieldFetch,
  );
  if (ownedItemsResult.truncated) {
    dropped.push({
      contractAddress: "*",
      tokenId: "*",
      reason: `wieldFetch pagination truncated after ${ownedItemsResult.pagesFetched} page(s) (cap=${MAX_OWNED_ITEMS_PAGES}) — some owned items may be missing from this result`,
    });
  }
  const byContract = groupByContract(ownedItemsResult.items);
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
        dropped.push({
          contractAddress,
          tokenId,
          reason: result.reason,
          code: result.code,
        });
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
