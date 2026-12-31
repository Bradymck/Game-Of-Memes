import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveOwnedInstances } from "../src/chain/resolveOwnedInstances";
import { COLLECTION_REGISTRY } from "../src/registry/index";
import { createRegistry } from "../src/registry";
import { loadPublishedContent } from "../src/publishedContent";
import { manifestToPublishedDesignLookup } from "../src/manifest";
import {
  TokenSampleFileSchema,
  type TokenSampleFile,
} from "../src/pipeline/tokenSample";
import type {
  ChainReader,
  WieldOwnerFetch,
  MetadataFetch,
} from "../src/chain/types";

const OWNER = "0xOwner00000000000000000000000000000000";
const BASED_KIDS = COLLECTION_REGISTRY.find(
  (e) => e.collectionSlug === "based-kids",
)!;

function tokenMeta(rarity: string, tokenId: string) {
  return {
    name: `Based Kids #${tokenId}`,
    image: `ipfs://fake/${tokenId}.png`,
    attributes: [{ trait_type: "Rarity", value: rarity }],
  };
}

describe("resolveOwnedInstances", () => {
  it("pages through wieldFetch until nextCursor is undefined, with no hardcoded limit", async () => {
    const wieldFetch: WieldOwnerFetch = vi
      .fn()
      .mockResolvedValueOnce({
        items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "1" }],
        nextCursor: "page2",
      })
      .mockResolvedValueOnce({
        items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "2" }],
        nextCursor: "page3",
      })
      .mockResolvedValueOnce({
        items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "3" }],
      });

    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue([OWNER, OWNER, OWNER]),
      getRarities: vi.fn().mockResolvedValue([1, 1, 1]),
      getTokenURIs: vi
        .fn()
        .mockResolvedValue(["ipfs://x/1", "ipfs://x/2", "ipfs://x/3"]),
    };
    const metadataFetch: MetadataFetch = vi
      .fn()
      .mockImplementation(async (uri: string) =>
        tokenMeta("Common", uri.split("/").pop()!),
      );

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
    });

    expect(wieldFetch).toHaveBeenCalledTimes(3);
    expect(result.instances).toHaveLength(3);
    expect(result.dropped).toEqual([]);
  });

  it("finding #9: a wieldFetch that never stops paginating is capped at 50 pages and reports truncation, instead of hanging forever", async () => {
    let calls = 0;
    const wieldFetch: WieldOwnerFetch = vi.fn().mockImplementation(async () => {
      calls++;
      return {
        items: [
          {
            contractAddress: BASED_KIDS.contractAddress,
            tokenId: String(calls),
          },
        ],
        // A pathological upstream: always another page, never `undefined`.
        nextCursor: `page-${calls + 1}`,
      };
    });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue([]),
      getRarities: vi.fn().mockResolvedValue([]),
      getTokenURIs: vi.fn().mockResolvedValue([]),
    };
    const metadataFetch: MetadataFetch = vi.fn();

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
    });

    expect(wieldFetch).toHaveBeenCalledTimes(50);
    expect(
      result.dropped.some(
        (d) =>
          d.contractAddress === "*" && /truncated after 50 page/.test(d.reason),
      ),
    ).toBe(true);
  });

  it("finding #9: a repeating (cyclic) cursor is treated as truncation rather than looping forever", async () => {
    const wieldFetch: WieldOwnerFetch = vi
      .fn()
      .mockResolvedValueOnce({
        items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "1" }],
        nextCursor: "page2",
      })
      .mockResolvedValueOnce({
        items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "2" }],
        // Cycles back to a cursor already seen.
        nextCursor: "page2",
      });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue([]),
      getRarities: vi.fn().mockResolvedValue([]),
      getTokenURIs: vi.fn().mockResolvedValue([]),
    };
    const metadataFetch: MetadataFetch = vi.fn();

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
    });

    expect(wieldFetch).toHaveBeenCalledTimes(2);
    expect(
      result.dropped.some(
        (d) =>
          d.contractAddress === "*" && /truncated after 2 page/.test(d.reason),
      ),
    ).toBe(true);
  });

  it("skips unopened tokens (on-chain rarity 0)", async () => {
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: [
        { contractAddress: BASED_KIDS.contractAddress, tokenId: "1" },
        { contractAddress: BASED_KIDS.contractAddress, tokenId: "2" },
      ],
    });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue([OWNER, OWNER]),
      getRarities: vi.fn().mockResolvedValue([0, 1]),
      getTokenURIs: vi.fn().mockResolvedValue(["ipfs://x/2"]),
    };
    const metadataFetch: MetadataFetch = vi
      .fn()
      .mockResolvedValue(tokenMeta("Common", "2"));

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
    });

    expect(result.instances).toHaveLength(1);
    expect(result.instances[0]!.tokenId).toBe("2");
    expect(result.dropped).toContainEqual({
      contractAddress: BASED_KIDS.contractAddress,
      tokenId: "1",
      reason: "unopened (on-chain rarity 0)",
    });
  });

  it("drops a token whose on-chain owner doesn't match the queried wallet", async () => {
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "1" }],
    });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue(["0xSomeoneElse"]),
      getRarities: vi.fn().mockResolvedValue([1]),
      getTokenURIs: vi.fn().mockResolvedValue(["ipfs://x/1"]),
    };
    const metadataFetch: MetadataFetch = vi
      .fn()
      .mockResolvedValue(tokenMeta("Common", "1"));

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
    });

    expect(result.instances).toEqual([]);
    expect(result.dropped[0]!.reason).toBe("not owned by this wallet");
  });

  it("drops tokens from an unregistered/blocked contract", async () => {
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: [
        {
          contractAddress: "0xUnregisteredContract00000000000000000",
          tokenId: "1",
        },
      ],
    });
    const chain: ChainReader = {
      getOwners: vi.fn(),
      getRarities: vi.fn(),
      getTokenURIs: vi.fn(),
    };
    const metadataFetch: MetadataFetch = vi.fn();

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
    });

    expect(result.instances).toEqual([]);
    expect(result.dropped[0]!.reason).toBe(
      "contract is not in the collection registry",
    );
    expect(chain.getOwners).not.toHaveBeenCalled();
  });

  it("applies ipfs:// -> gateway HTTP mapping before calling metadataFetch", async () => {
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "1" }],
    });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue([OWNER]),
      getRarities: vi.fn().mockResolvedValue([1]),
      getTokenURIs: vi.fn().mockResolvedValue(["ipfs://bafy123/1.json"]),
    };
    const metadataFetch: MetadataFetch = vi
      .fn()
      .mockResolvedValue(tokenMeta("Common", "1"));

    await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
    });

    expect(metadataFetch).toHaveBeenCalledWith(
      "https://ipfs.io/ipfs/bafy123/1.json",
    );
  });

  it("drops (does not throw on) a metadataFetch rejection — a timeout in the caller's real fetch surfaces exactly this way", async () => {
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "1" }],
    });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue([OWNER]),
      getRarities: vi.fn().mockResolvedValue([1]),
      getTokenURIs: vi.fn().mockResolvedValue(["ipfs://x/1"]),
    };
    const metadataFetch: MetadataFetch = vi
      .fn()
      .mockRejectedValue(new Error("timeout"));

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
    });

    expect(result.instances).toEqual([]);
    expect(result.dropped[0]!.reason).toContain("metadata fetch failed");
    expect(result.dropped[0]!.code).toBe("METADATA_FETCH_FAILED");
  });

  it("MINOR regression (finding #6): a metadataFetch rejection's own raw error message never reaches the returned dropped[] reason", async () => {
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: [{ contractAddress: BASED_KIDS.contractAddress, tokenId: "1" }],
    });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue([OWNER]),
      getRarities: vi.fn().mockResolvedValue([1]),
      getTokenURIs: vi.fn().mockResolvedValue(["ipfs://x/1"]),
    };
    // A realistic failure mode: a misconfigured deployment's rejected
    // fetch embeds the (secret) API key it sent in its own error message.
    const metadataFetch: MetadataFetch = vi
      .fn()
      .mockRejectedValue(
        new Error(
          "fetch failed: 401 unauthorized (API-KEY=super-secret-value)",
        ),
      );
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      const result = await resolveOwnedInstances({
        owner: OWNER,
        wieldFetch,
        chain,
        metadataFetch,
        registry: COLLECTION_REGISTRY,
        contentVersion: "0.1.0",
      });

      expect(JSON.stringify(result.dropped)).not.toContain(
        "super-secret-value",
      );
      expect(result.dropped[0]).toEqual({
        contractAddress: BASED_KIDS.contractAddress,
        tokenId: "1",
        reason: "tokenURI metadata fetch failed",
        code: "METADATA_FETCH_FAILED",
      });
      // The real detail is still logged server-side, just never returned.
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("also returns one classified definition per unique design encountered", async () => {
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: [
        { contractAddress: BASED_KIDS.contractAddress, tokenId: "1" },
        { contractAddress: BASED_KIDS.contractAddress, tokenId: "2" },
      ],
    });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue([OWNER, OWNER]),
      getRarities: vi.fn().mockResolvedValue([1, 1]),
      getTokenURIs: vi.fn().mockResolvedValue(["ipfs://x/1", "ipfs://x/2"]),
    };
    const metadataFetch: MetadataFetch = vi
      .fn()
      .mockResolvedValueOnce(tokenMeta("Common", "1"))
      .mockResolvedValueOnce(tokenMeta("Common", "2"));

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
    });

    // Both tokens are the same sparse Common design -> 2 instances, 1 definition.
    expect(result.instances).toHaveLength(2);
    expect(result.definitions).toHaveLength(1);
    expect(result.definitions[0]!.id).toBe("based-kids/common-generic");
  });
});

/**
 * BLOCKER regression (finding #1): before this fix, the `definitionsById`
 * map in `resolveOwnedInstances` stored `classify(...)`'s output — whose
 * OWN `.id` field is recomputed from the live token's incomplete
 * attributes — under the correct `result.definitionId` key. For a rich,
 * PUBLISHED collection this produced a definition object whose `.id`
 * never matched the map key it was stored under (always the sparse
 * `"<slug>/<rarity>-generic"` shape instead of the real per-design id).
 * `createRegistry` indexes by a definition's OWN `.id`, so the real,
 * correctly-resolved id silently became unreachable (`UNKNOWN_CARD`) even
 * though `resolveOwnedInstances` returned it as the instance's
 * `definitionId` — the real bug a `vibe-most-wanted`/`mythic-y2kgames`
 * holder hit in production. Replaying every committed live token sample
 * (`raw/tokens/*.json`, the same fixtures the round-trip gate uses)
 * through the REAL wrapper (not just `resolveInstance`) is the only way
 * to catch this: `roundTrip.test.ts` calls `resolveInstance` directly and
 * never exercises this file's own `definitionsById`/`classify()` bug.
 */
describe("resolveOwnedInstances — finding #1 (BLOCKER): every returned definition's .id matches its instance's definitionId", () => {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const TOKENS_DIR = join(__dirname, "..", "raw", "tokens");

  function loadTokenSampleFiles(): TokenSampleFile[] {
    return readdirSync(TOKENS_DIR)
      .filter((f) => f.endsWith(".json"))
      .map((f) =>
        TokenSampleFileSchema.parse(
          JSON.parse(readFileSync(join(TOKENS_DIR, f), "utf8")),
        ),
      );
  }

  /** Resolves every committed sample for one collection through the real
   * `resolveOwnedInstances` wrapper, wiring `wieldFetch`/`chain` fakes
   * straight off the committed fixture data (no network) but exercising
   * every real line of production code from pagination through
   * `classify()`/registry lookup. Every fixture sample carries its own
   * real `computedMetadataId`/`metadata` (Phase 2c: the vendor's
   * RESOLVED-design endpoint, `content:sample-tokens`), so this always
   * exercises the PRIMARY (no-metadata-fetch) path — a real, shape-
   * accurate stand-in for the owner listing's own `boxes[]` items, per
   * the plan's "tests with fakes shaped like the real owner listing
   * payload" rule. `metadataFetch`/`getTokenURIs` are still wired (never
   * called for these samples) so this exercises the exact same input
   * shape a real caller provides. */
  async function resolveSampleFile(file: TokenSampleFile) {
    const owner = "0xSampleOwner000000000000000000000000000";

    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: file.samples.map((s) => ({
        contractAddress: file.contractAddress,
        tokenId: s.tokenId,
        computedMetadataId: s.computedMetadataId,
        metadata: s.metadata,
      })),
    });
    const chain: ChainReader = {
      getOwners: vi.fn().mockResolvedValue(file.samples.map(() => owner)),
      getRarities: vi
        .fn()
        .mockResolvedValue(file.samples.map((s) => s.rarityOnChain)),
      getTokenURIs: vi.fn().mockResolvedValue(file.samples.map(() => null)),
    };
    const metadataFetch: MetadataFetch = vi
      .fn()
      .mockRejectedValue(
        new Error(
          "metadataFetch should never be called — every fixture item carries computedMetadataId/metadata already",
        ),
      );

    const content = loadPublishedContent();
    const manifest = manifestToPublishedDesignLookup(content.manifest);

    const result = await resolveOwnedInstances({
      owner,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: content.contentVersion,
      manifest,
      publishedRegistry: content.registry,
    });
    expect(metadataFetch).not.toHaveBeenCalled();
    return result;
  }

  it("resolves every committed sample (rich and sparse collections) with definitions whose .id matches the instance's definitionId", async () => {
    const files = loadTokenSampleFiles();
    expect(files.length).toBeGreaterThan(0);

    let checked = 0;
    for (const file of files) {
      const result = await resolveSampleFile(file);
      for (const instance of result.instances) {
        checked++;
        const match = result.definitions.find(
          (d) => d.id === instance.definitionId,
        );
        expect(
          match,
          `${file.collectionSlug}#${instance.tokenId}: no returned definition has .id === "${instance.definitionId}"`,
        ).toBeDefined();
        expect(match!.id).toBe(instance.definitionId);
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("the client-composed registry (this file's own definitions) and the server's published registry agree on both a rich card and a sparse card", async () => {
    const files = loadTokenSampleFiles();
    const richFile = files.find(
      (f) =>
        COLLECTION_REGISTRY.find((e) => e.collectionSlug === f.collectionSlug)!
          .richTraitKeys.length > 0,
    )!;
    const sparseFile = files.find(
      (f) =>
        COLLECTION_REGISTRY.find((e) => e.collectionSlug === f.collectionSlug)!
          .richTraitKeys.length === 0,
    )!;
    expect(richFile).toBeDefined();
    expect(sparseFile).toBeDefined();

    const serverRegistry = loadPublishedContent().registry;

    for (const file of [richFile, sparseFile]) {
      const result = await resolveSampleFile(file);
      const clientRegistry = createRegistry(result.definitions);
      const publishedInstances = result.instances.filter((i) => !i.pending);
      expect(publishedInstances.length).toBeGreaterThan(0);
      for (const instance of publishedInstances) {
        const id = instance.definitionId;
        // Finding #1's actual claim: a client composing its OWN registry
        // from resolveOwnedInstances' output validates a deck containing
        // this card EXACTLY as the server (which only ever sees the
        // published snapshot) would — same has(), same get() — for both a
        // rich card (vibe-most-wanted/mythic-y2kgames) and a sparse card
        // (based-kids and friends).
        expect(clientRegistry.has(id)).toBe(true);
        expect(serverRegistry.has(id)).toBe(true);
        expect(clientRegistry.get(id)).toEqual(serverRegistry.get(id));
      }
    }
  });
});

/**
 * MAJOR regression (finding #5): `/api/collection` used to resolve every
 * owned token's tokenURI SEQUENTIALLY (one `await` per token, up to 15s
 * each) with no cap on how many tokens a single request would attempt —
 * a large real wallet could make one request run for minutes with no
 * graceful failure mode. These tests cover the three independent bounds
 * added: a hard token cap (surfaced as `TOKEN_CAP`), bounded concurrency
 * for the metadata-fetch phase, and an overall per-request deadline
 * (surfaced as `DEADLINE_EXCEEDED`).
 */
describe("resolveOwnedInstances — finding #5: token cap, bounded concurrency, request deadline", () => {
  function fiveItemFixture() {
    const items = ["1", "2", "3", "4", "5"].map((tokenId) => ({
      contractAddress: BASED_KIDS.contractAddress,
      tokenId,
    }));
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({ items });
    const chain: ChainReader = {
      getOwners: vi
        .fn()
        .mockImplementation(async (_addr, ids: string[]) =>
          ids.map(() => OWNER),
        ),
      getRarities: vi
        .fn()
        .mockImplementation(async (_addr, ids: string[]) => ids.map(() => 1)),
      getTokenURIs: vi
        .fn()
        .mockImplementation(async (_addr, ids: string[]) =>
          ids.map((id) => `sample://${id}`),
        ),
    };
    return { wieldFetch, chain };
  }

  it("caps resolution at maxTokens and drops every excess item with code TOKEN_CAP, never calling chain/metadata for it", async () => {
    const { wieldFetch, chain } = fiveItemFixture();
    const metadataFetch: MetadataFetch = vi
      .fn()
      .mockImplementation(async (uri: string) =>
        tokenMeta("Common", uri.replace("sample://", "")),
      );

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
      maxTokens: 3,
    });

    expect(result.instances).toHaveLength(3);
    expect(result.instances.map((i) => i.tokenId)).toEqual(["1", "2", "3"]);
    const capDrops = result.dropped.filter((d) => d.code === "TOKEN_CAP");
    expect(capDrops.map((d) => d.tokenId).sort()).toEqual(["4", "5"]);
    expect(capDrops.every((d) => /cap=3/.test(d.reason))).toBe(true);
    // The chain/metadata layer is never even asked about the capped-out
    // items — the cap is enforced before any per-token call.
    expect(chain.getOwners).toHaveBeenCalledWith(BASED_KIDS.contractAddress, [
      "1",
      "2",
      "3",
    ]);
    expect(metadataFetch).toHaveBeenCalledTimes(3);
  });

  it("fetches tokenURI metadata with bounded concurrency, not one at a time", async () => {
    const { wieldFetch, chain } = fiveItemFixture();
    let inFlight = 0;
    let maxObservedInFlight = 0;
    const metadataFetch: MetadataFetch = vi
      .fn()
      .mockImplementation(async (uri: string) => {
        inFlight++;
        maxObservedInFlight = Math.max(maxObservedInFlight, inFlight);
        // Yield the microtask/macrotask queue so other concurrently-
        // dispatched fetches actually get a chance to start before this
        // one resolves — a purely synchronous mock would never reveal a
        // sequential-vs-concurrent difference.
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return tokenMeta("Common", uri.replace("sample://", ""));
      });

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
      metadataConcurrency: 3,
    });

    expect(result.instances).toHaveLength(5);
    // With concurrency 3 and 5 tokens, at least a batch of 3 must overlap
    // — strictly greater than the old sequential behavior's max of 1, and
    // never more than the configured limit.
    expect(maxObservedInFlight).toBeGreaterThan(1);
    expect(maxObservedInFlight).toBeLessThanOrEqual(3);
  });

  it("stops starting new work once the deadline has passed, dropping the rest with code DEADLINE_EXCEEDED — across contract groups too", async () => {
    const basedKidsItems = ["1", "2"].map((tokenId) => ({
      contractAddress: BASED_KIDS.contractAddress,
      tokenId,
    }));
    const CARTEL = COLLECTION_REGISTRY.find(
      (e) => e.collectionSlug === "the-cartel",
    )!;
    const cartelItems = ["10"].map((tokenId) => ({
      contractAddress: CARTEL.contractAddress,
      tokenId,
    }));
    const wieldFetch: WieldOwnerFetch = vi.fn().mockResolvedValue({
      items: [...basedKidsItems, ...cartelItems],
    });
    const chain: ChainReader = {
      getOwners: vi
        .fn()
        .mockImplementation(async (_addr, ids: string[]) =>
          ids.map(() => OWNER),
        ),
      getRarities: vi
        .fn()
        .mockImplementation(async (_addr, ids: string[]) => ids.map(() => 1)),
      getTokenURIs: vi
        .fn()
        .mockImplementation(async (_addr, ids: string[]) =>
          ids.map((id) => `sample://${id}`),
        ),
    };
    const metadataFetch: MetadataFetch = vi.fn();

    // `now()` is called once to compute the deadline, then again right
    // before the FIRST contract group's metadata-fetch phase — returning
    // a value already past the deadline there means BOTH the first
    // group's own tokens (the "check right before this group's fetch
    // phase" branch) and the second group's tokens (the "deadline
    // already passed, don't even start" branch at the top of the outer
    // loop) end up dropped, without a single metadataFetch call.
    const now = vi.fn().mockReturnValueOnce(0).mockReturnValue(999_999);

    const result = await resolveOwnedInstances({
      owner: OWNER,
      wieldFetch,
      chain,
      metadataFetch,
      registry: COLLECTION_REGISTRY,
      contentVersion: "0.1.0",
      deadlineMs: 1000,
      now,
    });

    expect(result.instances).toEqual([]);
    expect(metadataFetch).not.toHaveBeenCalled();
    const deadlineDrops = result.dropped.filter(
      (d) => d.code === "DEADLINE_EXCEEDED",
    );
    expect(deadlineDrops.map((d) => d.tokenId).sort()).toEqual([
      "1",
      "10",
      "2",
    ]);
  });
});
