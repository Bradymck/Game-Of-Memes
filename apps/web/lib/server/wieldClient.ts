/**
 * Real, network-backed `WieldOwnerFetch` and `MetadataFetch`
 * (`@gom/content`'s `chain/types.ts`) for `/api/collection` — server-only.
 * `resolveOwnedInstances` (`packages/content`) never calls `fetch`
 * itself; every real caller supplies its own implementation of these two
 * interfaces, exactly like `packages/content/pipeline/ingest.ts`'s
 * `fetchAllDesigns` does for the DESIGN-catalog endpoint. This module is
 * the OWNER-listing counterpart: same host, same `API-KEY` header
 * convention, a different (per-wallet, not per-collection) endpoint.
 *
 * Env: `WIELD_API_KEY` (server-only) — same variable
 * `app/api/cards/route.ts` (deleted this stage) already used. Missing
 * means `/api/collection` fails closed with a 500 rather than silently
 * returning an empty collection — a wallet with a real collection must
 * never be told "you own nothing" because of a missing server config.
 *
 * PHASE 2C FIX (verified live): this request was missing
 * `includeMetadata=true` — without it, the owner listing's `boxes[]`
 * items carry NEITHER `computedMetadataId` NOR resolved `metadata` at
 * all (verified directly: the identical request against a real holder's
 * wallet returned bare ownership rows without that param, and the SAME
 * request with it added returned both fields on every opened token).
 * Without this fix, `resolveOwnedInstances` would fall back to the
 * on-chain-tokenURI path for EVERY real token — defeating the entire
 * point of Phase 2c's `computedMetadataId` identity scheme, since a
 * tokenURI never carries one (see `@gom/content`'s `instances/
 * resolveInstance.ts` header comment). This is now the PRIMARY path for
 * every real, opened token; the on-chain-tokenURI fallback in
 * `resolveOwnedInstances.ts` is reached only for a genuinely malformed
 * upstream row.
 */
import { objectIdBufferToHex, type WieldObjectId } from "@gom/content";
import type { WieldOwnedItem } from "@gom/content";

const WIELD_OWNER_URL = "https://build.wield.xyz/vibe/boosterbox/owner";
const FETCH_TIMEOUT_MS = 15_000;

export function getWieldApiKey(): string | undefined {
  return process.env.WIELD_API_KEY;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface WieldOwnerBoxTrait {
  key?: unknown;
  value?: unknown;
}

interface WieldOwnerBoxMetadata {
  name?: unknown;
  imageUrl?: unknown;
  traits?: WieldOwnerBoxTrait[];
  wear?: unknown;
  foil?: unknown;
}

interface WieldOwnerBoxRow {
  contractAddress?: unknown;
  tokenId?: unknown;
  computedMetadataId?: WieldObjectId | string;
  metadata?: WieldOwnerBoxMetadata;
}

interface WieldOwnerResponse {
  boxes?: WieldOwnerBoxRow[];
  data?: WieldOwnerBoxRow[];
  nextCursor?: unknown;
  cursor?: unknown;
}

function extractCursor(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function mapTraits(
  raw: WieldOwnerBoxTrait[] | undefined,
): { key: string; value: string }[] {
  if (!Array.isArray(raw)) return [];
  const traits: { key: string; value: string }[] = [];
  for (const entry of raw) {
    if (typeof entry.key === "string" && typeof entry.value === "string") {
      traits.push({ key: entry.key, value: entry.value });
    }
  }
  return traits;
}

/** Adapts one `boxes[]` row's own `computedMetadataId`/`metadata` (when
 * present — a "minted" but not-yet-opened token carries neither, per
 * the vendor's own boosterbox lifecycle) into `@gom/content`'s
 * `WieldOwnedItem` shape. `undefined`/`undefined` for a row missing
 * either field lets `resolveOwnedInstances` fall back to the on-chain
 * tokenURI path for just that one item. */
function toResolvedFields(
  row: WieldOwnerBoxRow,
): Pick<WieldOwnedItem, "computedMetadataId" | "metadata"> {
  if (!row.computedMetadataId || !row.metadata) return {};
  const computedMetadataId = objectIdBufferToHex(row.computedMetadataId);
  if (computedMetadataId.length === 0) return {};
  return {
    computedMetadataId,
    metadata: {
      name:
        typeof row.metadata.name === "string" ? row.metadata.name : undefined,
      imageUrl:
        typeof row.metadata.imageUrl === "string"
          ? row.metadata.imageUrl
          : undefined,
      traits: mapTraits(row.metadata.traits),
      wear:
        typeof row.metadata.wear === "string" ? row.metadata.wear : undefined,
      foil:
        typeof row.metadata.foil === "string" ? row.metadata.foil : undefined,
    },
  };
}

/**
 * One page of `owner`'s boosterbox holdings. Cursor-paginated (per the
 * plan's "cursor-paginated Wield fetch; today's `limit=200` silently
 * truncates" fix) — `resolveOwnedInstances`'s own `fetchAllOwnedItems`
 * caps total pages/detects a repeating cursor on the CALLER side
 * (finding #9), so this function itself stays a thin, honest single-page
 * fetch with no pagination-safety opinion of its own.
 */
export function createWieldOwnerFetch(apiKey: string) {
  return async function wieldOwnerFetch(
    owner: string,
    cursor: string | undefined,
  ) {
    const url = new URL(`${WIELD_OWNER_URL}/${owner}`);
    url.searchParams.set("chainId", "8453");
    url.searchParams.set("includeMetadata", "true");
    if (cursor) url.searchParams.set("cursor", cursor);

    const response = await fetchWithTimeout(url.toString(), {
      headers: { "API-KEY": apiKey, Accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(
        `Wield owner listing failed: ${response.status} ${await response.text().catch(() => "")}`,
      );
    }
    const body = (await response.json()) as WieldOwnerResponse;
    const rows = body.boxes ?? body.data ?? [];
    const items: WieldOwnedItem[] = rows
      .filter(
        (row): row is WieldOwnerBoxRow & { contractAddress: string } =>
          typeof row.contractAddress === "string" &&
          (typeof row.tokenId === "string" || typeof row.tokenId === "number"),
      )
      .map((row) => ({
        contractAddress: row.contractAddress,
        tokenId: String(row.tokenId),
        ...toResolvedFields(row),
      }));

    return {
      items,
      nextCursor: extractCursor(body.nextCursor ?? body.cursor),
    };
  };
}

/**
 * FALLBACK ONLY (Phase 2c — see `@gom/content`'s `chain/types.ts`
 * `ChainReader.getTokenURIs` doc comment): fetches and parses one
 * tokenURI's JSON metadata, with a timeout (per the plan's "tokenURI
 * fetch ... with a timeout" rule) — `ipfsToHttp` (`@gom/content`'s
 * `chain/index.ts`) has already been applied by the caller before this
 * runs. Reached only for an owner-listing item that lacked
 * `computedMetadataId`/`metadata` (a malformed upstream row) — every
 * normal opened token resolves via `createWieldOwnerFetch`'s own
 * resolved fields above, with no per-token network call at all.
 */
export async function fetchMetadataJson(tokenUri: string): Promise<unknown> {
  const response = await fetchWithTimeout(tokenUri, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`metadata fetch failed: ${response.status}`);
  }
  return response.json();
}
