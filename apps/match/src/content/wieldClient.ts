/**
 * The real, network-backed `VendorTokenFetch` (`resolvePending.ts`)
 * against the vendor's per-token RESOLVED-design endpoint —
 *
 *   GET https://build.wield.xyz/vibe/boosterbox/?contractAddress=<addr>
 *       &tokenId=<id>&chainId=8453&includeMetadata=true
 *   header: API-KEY: <key>
 *
 * — the SAME endpoint `packages/content`'s `content:sample-tokens`/
 * `content:probe-live` scripts and `apps/web`'s owner-listing fetch
 * ultimately read from (ground truth: the creators REPUBLISHED their
 * card sets, so this per-token endpoint's own `computedMetadataId` is
 * the one identity signal that survives — see `@gom/content`'s
 * `instances/resolveInstance.ts` header comment for the full story).
 *
 * `WIELD_API_KEY` is a Worker secret (`apps/match/README.md`'s secrets
 * table) — never logged, never echoed into a response body.
 */
import { objectIdBufferToHex, type ResolvedTokenMetadata } from "@gom/content";
import type { VendorResolvedToken } from "./resolvePending";

const BOOSTERBOX_URL = "https://build.wield.xyz/vibe/boosterbox/";
const FETCH_TIMEOUT_MS = 15_000;

interface WieldObjectId {
  buffer?: Record<string, number>;
}
interface WieldTrait {
  key?: unknown;
  value?: unknown;
}
interface WieldBoosterBoxResponse {
  boosterBox?: {
    rarity?: unknown;
    computedMetadataId?: WieldObjectId | string;
    metadata?: {
      name?: unknown;
      imageUrl?: unknown;
      traits?: WieldTrait[];
      wear?: unknown;
      foil?: unknown;
    };
  };
}

function mapTraits(raw: WieldTrait[] | undefined): { key: string; value: string }[] {
  if (!Array.isArray(raw)) return [];
  const traits: { key: string; value: string }[] = [];
  for (const entry of raw) {
    if (typeof entry.key === "string" && typeof entry.value === "string") {
      traits.push({ key: entry.key, value: entry.value });
    }
  }
  return traits;
}

export function createWieldVendorTokenFetch(apiKey: string) {
  return async function vendorTokenFetch(
    contractAddress: string,
    tokenId: string,
  ): Promise<VendorResolvedToken | undefined> {
    const url = new URL(BOOSTERBOX_URL);
    url.searchParams.set("contractAddress", contractAddress);
    url.searchParams.set("tokenId", tokenId);
    url.searchParams.set("chainId", "8453");
    url.searchParams.set("includeMetadata", "true");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(url.toString(), {
        headers: { "API-KEY": apiKey },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      throw new Error(`boosterbox fetch failed: HTTP ${response.status}`);
    }
    const body = (await response.json()) as WieldBoosterBoxResponse;
    const box = body.boosterBox;
    if (!box || !box.computedMetadataId || typeof box.rarity !== "number") {
      return undefined;
    }

    const computedMetadataId = objectIdBufferToHex(box.computedMetadataId);
    if (computedMetadataId.length === 0) return undefined;

    const metadata: ResolvedTokenMetadata = {
      name: typeof box.metadata?.name === "string" ? box.metadata.name : undefined,
      imageUrl:
        typeof box.metadata?.imageUrl === "string"
          ? box.metadata.imageUrl
          : undefined,
      traits: mapTraits(box.metadata?.traits),
      wear: typeof box.metadata?.wear === "string" ? box.metadata.wear : undefined,
      foil: typeof box.metadata?.foil === "string" ? box.metadata.foil : undefined,
    };

    return {
      computedMetadataId,
      rarityOnChain: box.rarity,
      metadata,
    };
  };
}
