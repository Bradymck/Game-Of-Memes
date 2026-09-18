/**
 * The testable core of `GET /api/collection?owner=0x...` — split from
 * `route.ts` for the same reason `lib/identity/handleIdentityRequest.ts`
 * is: Next.js's App Router only allows recognized route exports
 * (`GET`/`dynamic`/...) from a `route.ts` file, and this stage's HARD
 * RULE requires the wallet-collection path to be unit-tested with
 * injected `wieldFetch`/`chain`/`metadataFetch` fakes, never a real
 * network/chain call.
 *
 * Per the plan's "one read path" rule: this is the ONLY place `apps/web`
 * resolves a wallet's owned cards. It calls `packages/content`'s
 * `resolveOwnedInstances` (full pagination, full classifier, join-index
 * resolution) — never the old `/api/cards` Creature-only, `limit=200`
 * on-chain scan this stage deletes.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  COLLECTION_REGISTRY,
  ipfsToHttp,
  isStarterDefinitionId,
  loadPublishedContent,
  manifestToPublishedDesignLookup,
  resolveOwnedInstances,
  type CardInstance,
  type ChainReader,
  type DroppedOwnedItem,
  type MetadataFetch,
  type WieldOwnerFetch,
} from "@gom/content";
import type { CardDefinition } from "@gom/engine";
import { clientIp } from "../../../lib/identity/handleIdentityRequest";
import { checkRateLimit } from "../../../lib/identity/rateLimit";

export interface CollectionRouteDeps {
  wieldFetch: WieldOwnerFetch;
  chain: ChainReader;
  /** Already-`ipfsToHttp`-normalized inside this handler before it's
   * called — a caller's fake never needs to know about IPFS gateways. */
  metadataFetch: MetadataFetch;
  /** Injectable clock — tests pass a fixed value for deterministic cache
   * expiry assertions instead of racing `Date.now()`. */
  now?: () => number;
}

export interface CollectionResponseBody {
  owner: string;
  contentVersion: string;
  instances: CardInstance[];
  /** Every definition an owned instance resolved to, PLUS the free
   * starter set — never the full published catalog (per the plan's
   * "only those referenced + starter" rule, keeping the payload small). */
  definitions: CardDefinition[];
  dropped: DroppedOwnedItem[];
  /** Count of `instances` with `pending: true` — a design that resolved
   * but isn't in the currently published content manifest yet. */
  pending: number;
  cached: boolean;
}

const ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;
/** Documented, not configurable per-request: a caller can't extend its
 * own cache window. */
const CACHE_TTL_MS = 60_000;

interface CacheEntry {
  body: CollectionResponseBody;
  expiresAt: number;
}

/** Finding #10 (MINOR, verified live): this cache used to have a TTL but
 * no bound on how many DISTINCT owners it would ever hold at once — every
 * unique `owner` address that ever hit this route added one more entry
 * for the rest of the process's lifetime (an expired entry isn't
 * evicted, just ignored until something happens to overwrite it), so a
 * long-lived server process fielding requests from many distinct wallets
 * grows this `Map` without limit. Bounded the same way `lib/identity/
 * rateLimit.ts`'s bucket map already bounds itself: a plain `Map`
 * iterates in INSERTION order, so re-inserting a touched key (delete +
 * set) moves it to the most-recently-used end, making `cache.keys()
 * .next()` always the true least-recently-used entry to evict once at
 * capacity. */
const MAX_CACHED_OWNERS = 500;

/** Per-owner, in-memory, single-process cache — same documented
 * limitation `lib/identity/rateLimit.ts`'s bucket map already carries
 * (resets on redeploy, not shared across serverless instances). 60s is
 * short enough that a wallet's freshly-opened pack shows up well within
 * a normal play session without this route hammering Wield/the chain on
 * every render. */
const cache = new Map<string, CacheEntry>();

/** Marks `owner` as most-recently-used (moves it to the end of the Map's
 * iteration order) without changing its value — shared by both the
 * cache-hit read path and the cache-write path below. */
function touchCacheEntry(owner: string, entry: CacheEntry): void {
  cache.delete(owner);
  cache.set(owner, entry);
}

function setCacheEntry(owner: string, entry: CacheEntry): void {
  if (!cache.has(owner) && cache.size >= MAX_CACHED_OWNERS) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  touchCacheEntry(owner, entry);
}

/** Test-only: clears the per-owner cache so tests don't leak state into
 * each other via this module's shared `Map`. */
export function resetCollectionCacheForTests(): void {
  cache.clear();
}

/**
 * Phase 2c: `/api/card-image`'s only way to resolve a PENDING id's real
 * vendor image URL server-side — never from a client-supplied URL (per
 * the plan's "Art" rule), and never keyed by a specific owner: a pending
 * `definitionId` is globally unique (keyed on the design's own
 * `computedMetadataId` — see `@gom/content`'s `classifier/designKey.ts`)
 * and its `metadata.image` is a property of the DESIGN, not of whichever
 * wallet happens to hold it, so `game-board.tsx`'s rendering code (which
 * may be drawing the OPPONENT's card, whose wallet this browser never
 * called `/api/collection` for at all) doesn't need to know or send an
 * owner address to resolve it — only the id.
 *
 * Scans every currently-cached owner's `/api/collection` response (the
 * SAME `Map` that route's own handler reads/writes — no second cache,
 * bounded by that Map's own `MAX_CACHED_OWNERS` eviction) for a
 * definition whose `.id` matches. A linear scan is fine here: this is a
 * low-QPS, already-rate-limited proxy route with a generous fetch
 * budget, not a hot path. Deliberately ignores `expiresAt` — a stale-
 * but-still-cached image URL is harmless (the vendor's own image host is
 * still the one serving it either way) and a player mid-match should
 * never have a card's art vanish out from under them just because the
 * 60s TTL happened to lapse.
 */
export function getCachedPendingDefinition(
  definitionId: string,
): CardDefinition | undefined {
  for (const entry of cache.values()) {
    const match = entry.body.definitions.find((d) => d.id === definitionId);
    if (match) return match;
  }
  return undefined;
}

export async function handleCollectionRequest(
  req: NextRequest,
  deps: CollectionRouteDeps,
): Promise<NextResponse> {
  const now = deps.now ?? (() => Date.now());

  if (!checkRateLimit(`collection:${clientIp(req)}`, now())) {
    return NextResponse.json({ error: "rate limited" }, { status: 429 });
  }

  const { searchParams } = new URL(req.url);
  const ownerParam = searchParams.get("owner");
  if (!ownerParam || !ADDRESS_PATTERN.test(ownerParam)) {
    return NextResponse.json(
      { error: "owner must be a 0x-prefixed, 40-hex-character address" },
      { status: 400 },
    );
  }
  const owner = ownerParam.toLowerCase();

  const cached = cache.get(owner);
  if (cached && cached.expiresAt > now()) {
    touchCacheEntry(owner, cached);
    return NextResponse.json({ ...cached.body, cached: true });
  }

  const content = loadPublishedContent();
  const manifest = manifestToPublishedDesignLookup(content.manifest);

  let result: Awaited<ReturnType<typeof resolveOwnedInstances>>;
  try {
    result = await resolveOwnedInstances({
      owner,
      wieldFetch: deps.wieldFetch,
      chain: deps.chain,
      metadataFetch: (tokenUri) => deps.metadataFetch(ipfsToHttp(tokenUri)),
      registry: COLLECTION_REGISTRY,
      contentVersion: content.contentVersion,
      manifest,
      // Finding #1: resolve a PUBLISHED id's real `CardDefinition` by id
      // from the published snapshot's own registry — never by
      // re-classifying a live token's own (necessarily incomplete)
      // attributes. See `resolveOwnedInstances.ts`'s own comment.
      publishedRegistry: content.registry,
    });
  } catch (err) {
    // Never publish a raw upstream error to the client — a Wield/RPC
    // failure message can embed request URLs or, in a misconfigured
    // deployment, a rejected API key. Log server-side, return a code.
    console.error("/api/collection: resolveOwnedInstances failed", err);
    return NextResponse.json(
      { error: "COLLECTION_FETCH_FAILED" },
      { status: 502 },
    );
  }

  const starterDefinitions = content.definitions.filter((d) =>
    isStarterDefinitionId(d.id),
  );
  const body: CollectionResponseBody = {
    owner,
    contentVersion: content.contentVersion,
    instances: result.instances,
    definitions: [...result.definitions, ...starterDefinitions],
    dropped: result.dropped,
    pending: result.instances.filter((i) => i.pending === true).length,
    cached: false,
  };

  setCacheEntry(owner, { body, expiresAt: now() + CACHE_TTL_MS });

  return NextResponse.json(body);
}
