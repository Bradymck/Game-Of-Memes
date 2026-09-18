import type { CardDefinition, ContentRegistry } from "@gom/engine";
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

/** This package's `tsconfig.base.json` only includes the `ES2022` lib
 * (no `dom`/`webworker`/`node` lib) so it stays runtime-agnostic — real
 * Node, the Cloudflare Workers runtime, and every bundler this monorepo
 * targets all provide a global `console`, but the TYPE isn't ambiently
 * declared without one of those libs. A minimal local shim (finding #6)
 * rather than widening `lib` for the whole package over one log call. */
declare const console: { error: (...args: unknown[]) => void };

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
  /**
   * Finding #1 (BLOCKER): the published content snapshot's own
   * `ContentRegistry` (`loadPublishedContent().registry`) — the ONLY
   * correct source for a PUBLISHED definition's real `CardDefinition`
   * object. See the block below for why `classify()` can never safely
   * stand in for this lookup once a design is published. Optional so a
   * pre-publish bootstrap caller (or an existing test with no real
   * snapshot at all) still gets a usable, if classify()-derived, result
   * instead of a required argument it doesn't have yet.
   */
  publishedRegistry?: ContentRegistry;
  /** Finding #5: overrides `MAX_TOKENS_TO_RESOLVE`. Test-only knob — a
   * real caller (`/api/collection`) never sets this. */
  maxTokens?: number;
  /** Finding #5: overrides `DEFAULT_DEADLINE_MS`. Test-only knob. */
  deadlineMs?: number;
  /** Finding #5: overrides `METADATA_FETCH_CONCURRENCY`. Test-only knob. */
  metadataConcurrency?: number;
  /** Finding #5: injectable clock, so a deadline test doesn't need a real
   * wall-clock sleep. Defaults to `Date.now`. */
  now?: () => number;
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

/**
 * Finding #5 (MAJOR, verified live): `/api/collection` used to run every
 * tokenURI metadata fetch (one real HTTP request each, up to
 * `FETCH_TIMEOUT_MS`=15s apiece) SEQUENTIALLY, one at a time, with no
 * upper bound on how many tokens a single request would attempt to
 * resolve at all — a wallet holding hundreds/thousands of real tokens
 * could make one request run for many minutes, well past any serverless
 * function's execution limit, with no way to fail gracefully in between.
 * Three independent bounds, all surfaced honestly in `dropped` (never a
 * silent partial result):
 *   - `MAX_TOKENS_TO_RESOLVE`: a hard cap on how many owned items this
 *     call will EVER attempt (checked once, before any chain/metadata
 *     call) — bounds worst-case cost regardless of wallet size.
 *   - `METADATA_FETCH_CONCURRENCY`: tokenURI metadata fetches within one
 *     contract group run with bounded parallelism instead of one at a
 *     time — the dominant real-world latency win (8x fewer serial 15s
 *     timeouts in the worst case).
 *   - `DEFAULT_DEADLINE_MS`: an overall wall-clock budget for the WHOLE
 *     call — checked between contract groups and again right before each
 *     group's metadata-fetch phase (its own most expensive, most
 *     variable-latency step), so a slow-but-not-yet-timed-out upstream
 *     can't make the total request run indefinitely. Never aborts a
 *     call already in flight (no partial/torn fetch) — only stops
 *     STARTING new ones once the deadline has passed.
 */
const MAX_TOKENS_TO_RESOLVE = 600;
const METADATA_FETCH_CONCURRENCY = 8;
const DEFAULT_DEADLINE_MS = 20_000;

/** Generic bounded-concurrency map: at most `concurrency` `worker` calls
 * in flight at once, results returned in the SAME order as `items`
 * regardless of completion order (a fixed-size pool of "runner" loops
 * each claiming the next unclaimed index) — callers depend on this for
 * deterministic `instances`/`dropped` ordering under concurrency. */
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

  // Finding #5: hard token cap, enforced once here — before any
  // chain/metadata call — so a wallet with more owned items than a
  // single request will ever resolve gets an honest, itemized
  // `TOKEN_CAP` drop for every excess item instead of a request that
  // silently runs forever (or hits a platform execution-time kill).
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

    // Finding #5: the deadline is checked again here, right before this
    // group's metadata-fetch phase — its own most expensive, most
    // variable-latency step (real network fetches, up to 15s each) — not
    // just once at the top of the outer loop, since chain calls above
    // (multicalls) can themselves eat into the budget before a single
    // metadata fetch has even started.
    if (now() >= deadlineAt) {
      deadlinePassed = true;
      for (const tokenId of verifiedTokenIds) {
        dropped.push({
          contractAddress,
          tokenId,
          reason:
            "request deadline exceeded before tokenURI metadata could be fetched",
          code: "DEADLINE_EXCEEDED",
        });
      }
      continue;
    }

    const tokenUris = await input.chain.getTokenURIs(
      contractAddress,
      verifiedTokenIds,
    );

    // Finding #5: bounded concurrency (default 8) instead of one
    // sequential `await` per token — the dominant real-world latency fix
    // for a wallet with many real tokens. `mapWithConcurrency` preserves
    // `verifiedTokenIds` order in its returned array regardless of which
    // fetch actually finishes first, so `instances`/`dropped` ordering
    // stays deterministic exactly as it was under the old sequential
    // loop.
    const outcomes = await mapWithConcurrency(
      verifiedTokenIds,
      metadataConcurrency,
      async (tokenId, i): Promise<TokenOutcome> => {
        const tokenUri = tokenUris[i];
        if (!tokenUri) {
          return {
            droppedItem: {
              contractAddress,
              tokenId,
              reason: "tokenURI call failed",
            },
          };
        }

        let metadata: unknown;
        try {
          metadata = await input.metadataFetch(ipfsToHttp(tokenUri));
        } catch (error) {
          // Finding #6 (MINOR): never put a raw upstream error's own
          // message into a `dropped[]` reason — this whole result is
          // returned straight through as part of a normal 200 response
          // body (`/api/collection`), unlike a thrown error from this
          // function itself (which the caller's own try/catch already
          // maps to a safe code). A rejected fetch's message can embed a
          // request URL, a query string, or — in a misconfigured
          // deployment — a leaked API key. Log the real detail
          // server-side only; the client gets a stable code.
          console.error(
            `resolveOwnedInstances: metadataFetch failed for ${contractAddress}#${tokenId}`,
            error,
          );
          return {
            droppedItem: {
              contractAddress,
              tokenId,
              reason: "tokenURI metadata fetch failed",
              code: "METADATA_FETCH_FAILED",
            },
          };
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
          return {
            droppedItem: {
              contractAddress,
              tokenId,
              reason: result.reason,
              code: result.code,
            },
          };
        }

        // Finding #1 (BLOCKER, verified live): a PUBLISHED id must be
        // resolved BY ID from the published registry — never by calling
        // `classify()` again here. `classify()` recomputes its own id
        // (`designKey(normalized, ...)`) from THIS token's own live
        // `normalized` attributes, which for a rich collection never
        // include the collection's custom traits (a live tokenURI only
        // ever carries the six standard attributes — see `resolveInstance
        // .ts`'s header comment). `isRichDesign` therefore sees zero
        // custom traits and `classify` falls through to the SPARSE
        // `"<slug>/<rarity>-generic"` shape, whether or not this
        // collection is actually rich — a definition whose `.id` does
        // NOT match `result.definitionId` (the correct id, already
        // resolved via the manifest's image join index above). Storing
        // that mismatched object under the correct MAP key doesn't help:
        // `createRegistry` indexes by the definition's OWN `.id` field,
        // so the real id silently resolves to nothing (`UNKNOWN_CARD`)
        // while a phantom, unreachable id sits in the registry instead.
        const publishedDefinition = input.publishedRegistry?.get(
          result.definitionId,
        );
        if (publishedDefinition) {
          return {
            instance: result.instance,
            definitionId: result.definitionId,
            definition: publishedDefinition,
          };
        }

        // Not published (the pending sentinel, or a not-yet-published
        // sparse generic id) — there is no published definition to look
        // up, so this is the one legitimate case left for classify() to
        // synthesize a placeholder-art definition. Its own computed id
        // is forced to `result.definitionId` regardless of what
        // `classify` itself would have picked, so the map key and the
        // definition's `.id` always agree.
        const meta = metadata as RawTokenMetadata;
        const normalized = normalizeAttributes(
          Array.isArray(meta.attributes) ? meta.attributes : undefined,
        );
        const displayName =
          typeof meta.name === "string" ? meta.name : undefined;
        const image = typeof meta.image === "string" ? meta.image : undefined;
        const definition = classify(normalized, registryEntry, {
          displayName,
          image,
        });
        return {
          instance: result.instance,
          definitionId: result.definitionId,
          definition: { ...definition, id: result.definitionId },
        };
      },
    );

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
