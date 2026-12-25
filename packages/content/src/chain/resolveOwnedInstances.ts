import type { CardDefinition, ContentRegistry } from "@gom/engine";
import type { CardInstance } from "../schema";
import type { CollectionRegistryEntry } from "../registry/schema";
import { isClassifiable } from "../registry/policy";
import type { PublishedDesignLookup } from "../manifest";
import {
  resolveInstance,
  classifyResolvedToken,
  type ResolvedTokenMetadata,
} from "../instances/resolveInstance";
import { ipfsToHttp } from "./ipfs";
import type { ChainReader, MetadataFetch, WieldOwnerFetch } from "./types";

/** This package's `tsconfig.base.json` only includes the `ES2022` lib
 * (no `dom`/`webworker`/`node` lib) so it stays runtime-agnostic — real
 * Node, the Cloudflare Workers runtime, and every bundler this monorepo
 * targets all provide a global `console`, but the TYPE isn't ambiently
 * declared without one of those libs. A minimal local shim rather than
 * widening `lib` for the whole package over one log call. */
declare const console: { error: (...args: unknown[]) => void };

/**
 * Ports the owner-listing ownership-verification flow into
 * `packages/content`, per the plan's "one read path" rule: `apps/web`'s
 * `/api/collection` calls THIS function instead of re-implementing any of
 * it.
 *
 * PHASE 2C REWRITE (see `instances/resolveInstance.ts`'s header comment
 * for the full ground truth this corrects — catalog REPUBLISH, not lag).
 * The owner listing (`GET /vibe/boosterbox/owner/{owner}?chainId=8453
 * &includeMetadata=true` — the `includeMetadata=true` param is REQUIRED
 * and was VERIFIED LIVE to be missing from the pre-Phase-2c real
 * `wieldFetch` implementation) carries the vendor's own resolved design
 * identity (`computedMetadataId` + `metadata`) directly on every `boxes[]`
 * item once it's past "minted" (unopened) — no per-token network call
 * needed. This function now:
 *   - still verifies ownership + rarity ON-CHAIN exactly as before (a
 *     wallet's Wield listing is never trusted for "do you actually own
 *     this" or "what's its real rarity" — those stay authoritative
 *     on-chain reads).
 *   - for a token whose listing item ALREADY carries
 *     `computedMetadataId`/`metadata`, resolves it SYNCHRONOUSLY from
 *     that data — no tokenURI fetch, no `metadataFetch` call at all.
 *   - for a token whose listing item does NOT (a genuinely malformed
 *     upstream row; every real opened token this rewrite observed carried
 *     both), falls back to the OLD on-chain `tokenURI()` + `metadataFetch`
 *     flow — which can only ever resolve a SPARSE design (a live tokenURI
 *     never carries a collection's custom traits or a
 *     `computedMetadataId`); a rich collection's fallback token
 *     correctly resolves `pending` with `pendingReason: "NO_METADATA"`.
 */

export interface ResolveOwnedInstancesInput {
  owner: string;
  wieldFetch: WieldOwnerFetch;
  chain: ChainReader;
  metadataFetch: MetadataFetch;
  registry: readonly CollectionRegistryEntry[];
  contentVersion: string;
  manifest?: PublishedDesignLookup;
  /** The published content snapshot's own `ContentRegistry`
   * (`loadPublishedContent().registry`) — the ONLY correct source for a
   * PUBLISHED definition's real `CardDefinition` object. Optional so a
   * pre-publish bootstrap caller (or an existing test with no real
   * snapshot at all) still gets a usable, if `classify()`-derived, result
   * instead of a required argument it doesn't have yet. */
  publishedRegistry?: ContentRegistry;
  /** Overrides `MAX_TOKENS_TO_RESOLVE`. Test-only knob — a real caller
   * (`/api/collection`) never sets this. */
  maxTokens?: number;
  /** Overrides `DEFAULT_DEADLINE_MS`. Test-only knob. */
  deadlineMs?: number;
  /** Overrides `METADATA_FETCH_CONCURRENCY` (the fallback tokenURI-fetch
   * phase only — the primary, listing-metadata phase needs no
   * concurrency limit at all, since it makes zero network calls). */
  metadataConcurrency?: number;
  /** Injectable clock, so a deadline test doesn't need a real wall-clock
   * sleep. Defaults to `Date.now`. */
  now?: () => number;
}

export interface DroppedOwnedItem {
  contractAddress: string;
  tokenId: string;
  reason: string;
  /** Forwarded from `resolveInstance`'s own `ResolveInstanceFailureCode`
   * when the drop came from there (e.g. `"UNOPENED"`) — absent for a drop
   * this function decides on its own (a failed `ownerOf`/pagination
   * truncation/etc, which predate `resolveInstance` ever running). */
  code?: string;
}

export interface ResolveOwnedInstancesResult {
  instances: CardInstance[];
  definitions: CardDefinition[];
  dropped: DroppedOwnedItem[];
}

/**
 * A pathological or buggy upstream `nextCursor` (one that never returns
 * `undefined`, or cycles back to a cursor already seen) must not hang
 * this function forever, with no way for a caller to even detect it's
 * stuck. `MAX_OWNED_ITEMS_PAGES` bounds the damage a bad cursor can do
 * and `seenCursors` catches a REPEATING cursor (a cycle) even within that
 * cap. Either condition is reported via `truncated: true` rather than
 * silently returning a partial list.
 */
const MAX_OWNED_ITEMS_PAGES = 50;

interface FetchAllOwnedItemsResult {
  items: import("./types").WieldOwnedItem[];
  truncated: boolean;
  pagesFetched: number;
}

async function fetchAllOwnedItems(
  owner: string,
  wieldFetch: WieldOwnerFetch,
): Promise<FetchAllOwnedItemsResult> {
  const all: import("./types").WieldOwnedItem[] = [];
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

/**
 * Cost bounds (unchanged from the pre-Phase-2c design, still needed for
 * the fallback tokenURI-fetch path and for the overall request):
 *   - `MAX_TOKENS_TO_RESOLVE`: a hard cap on how many owned items this
 *     call will EVER attempt (checked once, before any chain call).
 *   - `METADATA_FETCH_CONCURRENCY`: FALLBACK tokenURI metadata fetches
 *     run with bounded parallelism instead of one at a time. The
 *     PRIMARY path (a listing item that already carries resolved
 *     metadata) makes no network call at all and needs no concurrency
 *     limit.
 *   - `DEFAULT_DEADLINE_MS`: an overall wall-clock budget for the WHOLE
 *     call.
 */
const MAX_TOKENS_TO_RESOLVE = 600;
const METADATA_FETCH_CONCURRENCY = 8;
const DEFAULT_DEADLINE_MS = 20_000;

/** Generic bounded-concurrency map: at most `concurrency` `worker` calls
 * in flight at once, results returned in the SAME order as `items`
 * regardless of completion order. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function runner(): Promise<void> {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
    }
  }
  const poolSize = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: poolSize }, runner));
  return results;
}

interface TokenOutcome {
  instance?: CardInstance;
  definitionId?: string;
  definition?: CardDefinition;
  droppedItem?: DroppedOwnedItem;
}

/** FALLBACK ONLY: adapts a raw on-chain tokenURI JSON blob into the same
 * `ResolvedTokenMetadata` shape the primary (listing-metadata) path
 * already has — `traits: []` always (ground truth, restated in
 * `instances/resolveInstance.ts`'s header comment: a live tokenURI never
 * carries a collection's custom traits), so a rich collection's fallback
 * token can never accidentally look rich-with-real-traits; only a sparse
 * collection's rarity-generic id ever resolves cleanly through this path. */
interface RawTokenUriJson {
  name?: unknown;
  image?: unknown;
  imageUrl?: unknown;
}

function tokenUriToResolvedMetadata(raw: unknown): ResolvedTokenMetadata {
  const meta = (
    typeof raw === "object" && raw !== null ? raw : {}
  ) as RawTokenUriJson;
  const imageUrl =
    typeof meta.image === "string"
      ? meta.image
      : typeof meta.imageUrl === "string"
        ? meta.imageUrl
        : undefined;
  return {
    name: typeof meta.name === "string" ? meta.name : undefined,
    imageUrl,
    traits: [],
  };
}

/**
 * Resolves one already-ownership/rarity-verified token to a
 * `TokenOutcome`, given its `ResolvedTokenMetadata` (from the owner
 * listing directly, or the tokenURI fallback) and `computedMetadataId`
 * (`undefined` for the fallback). Shared by both the synchronous primary
 * path and the fallback path below so they resolve/classify a pending
 * design identically.
 */
function resolveVerifiedToken(input: {
  contractAddress: string;
  tokenId: string;
  rarityOnChain: number;
  computedMetadataId: string | undefined;
  metadata: ResolvedTokenMetadata;
  registryEntry: CollectionRegistryEntry;
  contentVersion: string;
  manifest: PublishedDesignLookup | undefined;
  publishedRegistry: ContentRegistry | undefined;
}): TokenOutcome {
  const result = resolveInstance({
    contractAddress: input.contractAddress,
    chainId: 8453,
    tokenId: input.tokenId,
    rarityOnChain: input.rarityOnChain,
    computedMetadataId: input.computedMetadataId,
    metadata: input.metadata,
    registryEntry: input.registryEntry,
    contentVersion: input.contentVersion,
    manifest: input.manifest,
  });

  if (!result.ok) {
    return {
      droppedItem: {
        contractAddress: input.contractAddress,
        tokenId: input.tokenId,
        reason: result.reason,
        code: result.code,
      },
    };
  }

  const publishedDefinition = input.publishedRegistry?.get(result.definitionId);
  if (publishedDefinition) {
    return {
      instance: result.instance,
      definitionId: result.definitionId,
      definition: publishedDefinition,
    };
  }

  // Not published — the pending sentinel, or a not-yet-published id.
  // `classifyResolvedToken` normalizes/classifies with the IDENTICAL
  // logic `resolveInstance` just used to derive `result.definitionId` —
  // the shared function is what guarantees agreement by construction for
  // every case EXCEPT `NO_METADATA` (see that function's own doc
  // comment): a rich collection's on-chain-tokenURI-fallback token has
  // no `computedMetadataId` to classify a real rich definition from at
  // all, so `classifyResolvedToken` returns a sparse-generic-shaped
  // placeholder whose OWN `.id` can never equal `resolveInstance`'s
  // `pendingSentinelId` — forced to agree here, the one deliberate
  // exception to "never patch an id after the fact". The same function
  // is also what `apps/match`'s `resolvePending.ts` calls server-side,
  // so a client's own pending definition and the match server's
  // independently-derived one are always identical for the same real
  // token.
  const definition = {
    ...classifyResolvedToken({
      rarityOnChain: input.rarityOnChain,
      computedMetadataId: input.computedMetadataId,
      metadata: input.metadata,
      registryEntry: input.registryEntry,
    }),
    id: result.definitionId,
  };
  return {
    instance: result.instance,
    definitionId: result.definitionId,
    definition,
  };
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

  const maxTokens = input.maxTokens ?? MAX_TOKENS_TO_RESOLVE;
  let ownedItems = ownedItemsResult.items;
  if (ownedItems.length > maxTokens) {
    for (const item of ownedItems.slice(maxTokens)) {
      dropped.push({
        contractAddress: item.contractAddress,
        tokenId: item.tokenId,
        reason: `token cap exceeded (cap=${maxTokens}) — this wallet owns more items than a single request will resolve`,
        code: "TOKEN_CAP",
      });
    }
    ownedItems = ownedItems.slice(0, maxTokens);
  }

  const byContract = groupByContract(ownedItems);
  const registryByAddress = new Map(
    input.registry.map((entry) => [entry.contractAddress.toLowerCase(), entry]),
  );

  const now = input.now ?? Date.now;
  const deadlineAt = now() + (input.deadlineMs ?? DEFAULT_DEADLINE_MS);
  const metadataConcurrency =
    input.metadataConcurrency ?? METADATA_FETCH_CONCURRENCY;
  let deadlinePassed = false;

  for (const [contractAddressLower, items] of byContract) {
    if (deadlinePassed) {
      for (const item of items) {
        dropped.push({
          contractAddress: item.contractAddress,
          tokenId: item.tokenId,
          reason:
            "request deadline exceeded before this item could be resolved",
          code: "DEADLINE_EXCEEDED",
        });
      }
      continue;
    }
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

    const verified: { item: (typeof items)[number]; rarityOnChain: number }[] =
      [];
    for (let i = 0; i < tokenIds.length; i++) {
      const tokenId = tokenIds[i]!;
      const owner = owners[i];
      const rarityOnChain = rarities[i];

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
      if (!rarityOnChain || rarityOnChain <= 0) {
        dropped.push({
          contractAddress,
          tokenId,
          reason: "unopened (on-chain rarity 0)",
        });
        continue;
      }
      verified.push({ item: items[i]!, rarityOnChain });
    }

    if (verified.length === 0) continue;

    if (now() >= deadlineAt) {
      deadlinePassed = true;
      for (const { item } of verified) {
        dropped.push({
          contractAddress,
          tokenId: item.tokenId,
          reason:
            "request deadline exceeded before this item could be resolved",
          code: "DEADLINE_EXCEEDED",
        });
      }
      continue;
    }

    const outcomes: TokenOutcome[] = new Array(verified.length);
    const fallbackIndices: number[] = [];

    for (let i = 0; i < verified.length; i++) {
      const { item, rarityOnChain } = verified[i]!;
      if (item.computedMetadataId && item.metadata) {
        // PRIMARY path: no network call at all.
        outcomes[i] = resolveVerifiedToken({
          contractAddress,
          tokenId: item.tokenId,
          rarityOnChain,
          computedMetadataId: item.computedMetadataId,
          metadata: item.metadata,
          registryEntry,
          contentVersion: input.contentVersion,
          manifest: input.manifest,
          publishedRegistry: input.publishedRegistry,
        });
      } else {
        fallbackIndices.push(i);
      }
    }

    if (fallbackIndices.length > 0) {
      const fallbackTokenIds = fallbackIndices.map(
        (i) => verified[i]!.item.tokenId,
      );
      const tokenUris = await input.chain.getTokenURIs(
        contractAddress,
        fallbackTokenIds,
      );

      const fallbackOutcomes = await mapWithConcurrency(
        fallbackIndices,
        metadataConcurrency,
        async (verifiedIndex, fallbackPosition): Promise<TokenOutcome> => {
          const { item, rarityOnChain } = verified[verifiedIndex]!;
          const tokenUri = tokenUris[fallbackPosition];
          if (!tokenUri) {
            return {
              droppedItem: {
                contractAddress,
                tokenId: item.tokenId,
                reason: "tokenURI call failed",
              },
            };
          }

          let raw: unknown;
          try {
            raw = await input.metadataFetch(ipfsToHttp(tokenUri));
          } catch (error) {
            // Never put a raw upstream error's own message into a
            // `dropped[]` reason — this whole result is returned straight
            // through as part of a normal 200 response body (`/api/
            // collection`). Log the real detail server-side only.
            console.error(
              `resolveOwnedInstances: metadataFetch failed for ${contractAddress}#${item.tokenId}`,
              error,
            );
            return {
              droppedItem: {
                contractAddress,
                tokenId: item.tokenId,
                reason: "tokenURI metadata fetch failed",
                code: "METADATA_FETCH_FAILED",
              },
            };
          }

          return resolveVerifiedToken({
            contractAddress,
            tokenId: item.tokenId,
            rarityOnChain,
            computedMetadataId: undefined,
            metadata: tokenUriToResolvedMetadata(raw),
            registryEntry,
            contentVersion: input.contentVersion,
            manifest: input.manifest,
            publishedRegistry: input.publishedRegistry,
          });
        },
      );

      for (let i = 0; i < fallbackIndices.length; i++) {
        outcomes[fallbackIndices[i]!] = fallbackOutcomes[i]!;
      }
    }

    for (const outcome of outcomes) {
      if (outcome.droppedItem) {
        dropped.push(outcome.droppedItem);
        continue;
      }
      instances.push(outcome.instance!);
      if (!definitionsById.has(outcome.definitionId!)) {
        definitionsById.set(outcome.definitionId!, outcome.definition!);
      }
    }
  }

  return { instances, definitions: [...definitionsById.values()], dropped };
}
