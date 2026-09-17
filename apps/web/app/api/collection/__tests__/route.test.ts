import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COLLECTION_REGISTRY,
  loadPublishedContent,
  type ChainReader,
  type MetadataFetch,
  type WieldOwnerFetch,
} from "@gom/content";
import {
  handleCollectionRequest,
  resetCollectionCacheForTests,
} from "@/app/api/collection/handler";
import { resetRateLimitStateForTests } from "@/lib/identity/rateLimit";

const OWNER = "0xaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaBaB";
const BASED_KIDS = COLLECTION_REGISTRY.find(
  (e) => e.collectionSlug === "based-kids",
)!;

function makeRequest(query: string, ip = "203.0.113.9"): NextRequest {
  return new NextRequest(`http://localhost/api/collection${query}`, {
    headers: { "x-forwarded-for": ip },
  });
}

function publishedImageFor(definitionId: string): string {
  const { manifest } = loadPublishedContent();
  const entry = manifest.designs[definitionId];
  if (!entry) throw new Error(`expected ${definitionId} to be published`);
  return entry.sourceImageUrl;
}

interface Fixture {
  wieldFetch: WieldOwnerFetch;
  chain: ChainReader;
  metadataFetch: MetadataFetch;
}

/** One published `based-kids/common-generic` token (resolves cleanly,
 * non-pending), owned by `OWNER`. */
function oneResolvedCommon(): Fixture {
  const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
    items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "1" }],
  });
  const chain: ChainReader = {
    getOwners: vi.fn().mockResolvedValue([OWNER]),
    getRarities: vi.fn().mockResolvedValue([1]),
    getTokenURIs: vi.fn().mockResolvedValue(["https://example.test/1.json"]),
  };
  const metadataFetch: MetadataFetch = vi.fn().mockResolvedValue({
    name: "Based Kids #1",
    image: publishedImageFor("based-kids/common-generic"),
    attributes: [{ trait_type: "Rarity", value: "Common" }],
  });
  return { wieldFetch, chain, metadataFetch };
}

describe("GET /api/collection", () => {
  beforeEach(() => {
    resetRateLimitStateForTests();
    resetCollectionCacheForTests();
  });
  afterEach(() => {
    resetRateLimitStateForTests();
    resetCollectionCacheForTests();
  });

  it("400s for a missing owner", async () => {
    const { wieldFetch, chain, metadataFetch } = oneResolvedCommon();
    const res = await handleCollectionRequest(makeRequest(""), {
      wieldFetch,
      chain,
      metadataFetch,
    });
    expect(res.status).toBe(400);
  });

  it("400s for a malformed owner address", async () => {
    const { wieldFetch, chain, metadataFetch } = oneResolvedCommon();
    const res = await handleCollectionRequest(
      makeRequest("?owner=not-an-address"),
      { wieldFetch, chain, metadataFetch },
    );
    expect(res.status).toBe(400);
  });

  it("resolves a real published card and reports contentVersion + starter set + zero dropped", async () => {
    const { wieldFetch, chain, metadataFetch } = oneResolvedCommon();
    const res = await handleCollectionRequest(makeRequest(`?owner=${OWNER}`), {
      wieldFetch,
      chain,
      metadataFetch,
    });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.contentVersion).toBe(loadPublishedContent().contentVersion);
    expect(body.instances).toHaveLength(1);
    expect(body.instances[0].definitionId).toBe("based-kids/common-generic");
    expect(body.instances[0].pending).toBeUndefined();
    expect(body.pending).toBe(0);
    expect(body.dropped).toEqual([]);
    expect(
      body.definitions.some(
        (d: { id: string }) => d.id === "based-kids/common-generic",
      ),
    ).toBe(true);
    // Starter set is always included, even though this wallet owns zero
    // starter cards — the deck builder needs it for fill.
    expect(
      body.definitions.some((d: { id: string }) => !d.id.includes("/")),
    ).toBe(true);
    expect(body.cached).toBe(false);
  });

  it("reports a dropped unopened token", async () => {
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "9" }],
    });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue([OWNER]),
      getRarities: vi.fn().mockResolvedValue([0]),
      getTokenURIs: vi.fn().mockResolvedValue([null]),
    };
    const metadataFetch: MetadataFetch = vi.fn();

    const res = await handleCollectionRequest(makeRequest(`?owner=${OWNER}`), {
      wieldFetch,
      chain,
      metadataFetch,
    });
    const body = await res.json();
    expect(body.instances).toEqual([]);
    expect(body.dropped).toContainEqual({
      contractAddress: BASED_KIDS.contractAddress,
      tokenId: "9",
      reason: "unopened (on-chain rarity 0)",
    });
  });

  it("counts a NO_DESIGN_MATCH resolution as pending", async () => {
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "2" }],
    });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue([OWNER]),
      getRarities: vi.fn().mockResolvedValue([1]),
      getTokenURIs: vi.fn().mockResolvedValue(["https://example.test/2.json"]),
    };
    // An image from a host that is NOT one of based-kids' own known
    // image hosts — resolveInstance can't safely fall back to the
    // sparse generic id for it, so it resolves as pending with no real
    // definition match.
    const metadataFetch: MetadataFetch = vi.fn().mockResolvedValue({
      name: "Based Kids #2",
      image: "https://untrusted-host.example/2.png",
      attributes: [{ trait_type: "Rarity", value: "Common" }],
    });

    const res = await handleCollectionRequest(makeRequest(`?owner=${OWNER}`), {
      wieldFetch,
      chain,
      metadataFetch,
    });
    const body = await res.json();
    expect(body.instances).toHaveLength(1);
    expect(body.instances[0].pending).toBe(true);
    expect(body.pending).toBe(1);
  });

  it("caches per owner for 60s and serves the cached body without re-fetching", async () => {
    const { wieldFetch, chain, metadataFetch } = oneResolvedCommon();
    let now = 1_000_000;
    const deps = { wieldFetch, chain, metadataFetch, now: () => now };

    const first = await handleCollectionRequest(
      makeRequest(`?owner=${OWNER}`),
      deps,
    );
    expect((await first.json()).cached).toBe(false);
    expect(wieldFetch).toHaveBeenCalledTimes(1);

    now += 30_000; // still within the 60s window
    const second = await handleCollectionRequest(
      makeRequest(`?owner=${OWNER}`),
      deps,
    );
    expect((await second.json()).cached).toBe(true);
    expect(wieldFetch).toHaveBeenCalledTimes(1);

    now += 31_000; // past the 60s window (61s total)
    const third = await handleCollectionRequest(
      makeRequest(`?owner=${OWNER}`),
      deps,
    );
    expect((await third.json()).cached).toBe(false);
    expect(wieldFetch).toHaveBeenCalledTimes(2);
  });

  it("rate-limits repeated requests from the same IP", async () => {
    const { wieldFetch, chain, metadataFetch } = oneResolvedCommon();
    const ip = "198.51.100.7";
    let lastStatus = 200;
    for (let i = 0; i < 200; i++) {
      const res = await handleCollectionRequest(
        makeRequest(`?owner=${OWNER}`, ip),
        { wieldFetch, chain, metadataFetch },
      );
      lastStatus = res.status;
      if (lastStatus === 429) break;
    }
    expect(lastStatus).toBe(429);
  });

  it("returns a safe error code, not a raw upstream error message, when resolution fails", async () => {
    const wieldFetch: WieldOwnerFetch = vi
      .fn()
      .mockRejectedValue(
        new Error("Wield owner listing failed: API-KEY=super-secret-value"),
      );
    const chain: ChainReader = {
      getOwners: vi.fn(),
      getRarities: vi.fn(),
      getTokenURIs: vi.fn(),
    };
    const metadataFetch: MetadataFetch = vi.fn();

    const res = await handleCollectionRequest(makeRequest(`?owner=${OWNER}`), {
      wieldFetch,
      chain,
      metadataFetch,
    });
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("super-secret-value");
    expect(body.error).toBe("COLLECTION_FETCH_FAILED");
  });
});
