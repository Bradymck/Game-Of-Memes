import { describe, expect, it, vi } from "vitest";
import { resolveOwnedInstances } from "../src/chain/resolveOwnedInstances";
import { COLLECTION_REGISTRY } from "../src/registry/index";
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
