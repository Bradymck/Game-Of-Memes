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
 */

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

interface WieldOwnerBoxRow {
  contractAddress?: unknown;
  tokenId?: unknown;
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
    const items = rows
      .filter(
        (row): row is { contractAddress: string; tokenId: string } =>
          typeof row.contractAddress === "string" &&
          (typeof row.tokenId === "string" || typeof row.tokenId === "number"),
      )
      .map((row) => ({
        contractAddress: row.contractAddress,
        tokenId: String(row.tokenId),
      }));

    return {
      items,
      nextCursor: extractCursor(body.nextCursor ?? body.cursor),
    };
  };
}

/**
 * Fetches and parses one tokenURI's JSON metadata, with a timeout (per
 * the plan's "tokenURI fetch ... with a timeout" rule) — `ipfsToHttp`
 * (`@gom/content`'s `chain/index.ts`) has already been applied by the
 * caller before this runs.
 */
export async function fetchMetadataJson(tokenUri: string): Promise<unknown> {
  const response = await fetchWithTimeout(tokenUri, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`metadata fetch failed: ${response.status}`);
  }
  return response.json();
}
