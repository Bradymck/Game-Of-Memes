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

/** Per-owner, in-memory, single-process cache — same documented
 * limitation `lib/identity/rateLimit.ts`'s bucket map already carries
 * (resets on redeploy, not shared across serverless instances). 60s is
 * short enough that a wallet's freshly-opened pack shows up well within
 * a normal play session without this route hammering Wield/the chain on
 * every render. */
const cache = new Map<string, CacheEntry>();

/** Test-only: clears the per-owner cache so tests don't leak state into
 * each other via this module's shared `Map`. */
export function resetCollectionCacheForTests(): void {
  cache.clear();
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

  cache.set(owner, { body, expiresAt: now() + CACHE_TTL_MS });

  return NextResponse.json(body);
}
