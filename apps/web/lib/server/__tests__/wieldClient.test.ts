import { afterEach, describe, expect, it, vi } from "vitest";
import { createWieldOwnerFetch } from "../wieldClient";

/**
 * `createWieldOwnerFetch` is the ONE place `/api/collection` turns a real
 * Wield owner-listing response into `@gom/content`'s `WieldOwnedItem`
 * shape — the fix this test exists to pin down (verified live, during
 * Phase 2c's rewrite) is `includeMetadata=true`: without it, the owner
 * listing's `boxes[]` items carry neither `computedMetadataId` nor
 * resolved `metadata` at all, silently forcing every real token through
 * `resolveOwnedInstances`'s on-chain-tokenURI FALLBACK path — which can
 * never identify a rich design (see `@gom/content`'s `instances/
 * resolveInstance.ts` header comment) and defeats the entire point of
 * this stage's `computedMetadataId` identity scheme.
 *
 * The fixture below is a REAL boosterbox row captured live during this
 * rewrite's own verification probe (`GET /vibe/boosterbox/owner/{owner}
 * ?chainId=8453&includeMetadata=true`), with the real owner address
 * (some unrelated public collector's wallet, discovered by probing the
 * public API — never this project's own) replaced by a fixture address
 * per this stage's identity-safety rule.
 */

const FIXTURE_OWNER = "0x000000000000000000000000000000000fixed";

function realShapedBoxesResponse() {
  return {
    success: true,
    groupBy: null,
    boxes: [
      {
        _id: {
          buffer: {
            "0": 104,
            "1": 225,
            "2": 169,
            "3": 188,
            "4": 10,
            "5": 116,
            "6": 99,
            "7": 217,
            "8": 194,
            "9": 24,
            "10": 34,
            "11": 90,
          },
        },
        tokenId: 903,
        contractAddress: "0x537992b1f506045c02b49cb07d60af07e21b3f46",
        chainId: 8453,
        owner: FIXTURE_OWNER,
        rarity: 1,
        rarityName: "COMMON",
        status: "rarity_assigned",
        computedMetadataId: {
          buffer: {
            "0": 104,
            "1": 236,
            "2": 134,
            "3": 1,
            "4": 80,
            "5": 79,
            "6": 189,
            "7": 68,
            "8": 77,
            "9": 227,
            "10": 183,
            "11": 232,
          },
        },
        metadata: {
          name: "TINY LEGENDS 2 #3",
          description: "",
          imageUrl:
            "https://vibechain.com/api/proxy?url=https%3A%2F%2Fimagedelivery.net%2Fg4iQ0bIzMZrjFMgjAnSGfw%2Ffd923990-a9f5-4af0-c67d-3a2b45f40500%2Fpublic",
          unopenedImageUrl:
            "https://vibechain.com/api/proxy?url=https%3A%2F%2Fimagedelivery.net%2Fg4iQ0bIzMZrjFMgjAnSGfw%2F449e64c8-f49e-41b8-390e-0120fde84800%2Fpublic",
          disableFoil: false,
          disableWear: false,
          externalLink: "",
          wear: "0.8712593853",
          foil: "Normal",
          // Note: real "the-cartel"/sparse-collection rows observed live
          // carry no `traits` key at all when the design has none —
          // deliberately omitted here too, to cover that real shape.
        },
      },
      // A "minted" (unopened) row — carries neither `computedMetadataId`
      // nor `metadata` at all, verified live. `resolveOwnedInstances`
      // drops this one anyway (on-chain rarity 0), but the parsing here
      // must not choke on it.
      {
        _id: {
          buffer: {
            "0": 104,
            "1": 246,
            "2": 161,
            "3": 82,
            "4": 41,
            "5": 158,
            "6": 121,
            "7": 31,
            "8": 249,
            "9": 199,
            "10": 89,
            "11": 106,
          },
        },
        tokenId: 921,
        contractAddress: "0xc0b02e8e9f56a449cccdc83ae053b887f2e6ebdd",
        chainId: 8453,
        owner: FIXTURE_OWNER,
        rarity: 0,
        rarityName: "NOT_ASSIGNED",
        status: "minted",
      },
    ],
    pagination: { page: 1, limit: 50, total: 2, pages: 1 },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createWieldOwnerFetch", () => {
  it("requests includeMetadata=true (the fix: without it, computedMetadataId/metadata never appear on boxes[] at all)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => realShapedBoxesResponse(),
    });
    vi.stubGlobal("fetch", fetchMock);

    const wieldOwnerFetch = createWieldOwnerFetch("test-key");
    await wieldOwnerFetch(FIXTURE_OWNER, undefined);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(requestedUrl.searchParams.get("includeMetadata")).toBe("true");
    expect(requestedUrl.searchParams.get("chainId")).toBe("8453");
  });

  it("parses a real-shaped opened row's computedMetadataId (ObjectId buffer -> hex) and resolved metadata", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => realShapedBoxesResponse(),
      }),
    );

    const wieldOwnerFetch = createWieldOwnerFetch("test-key");
    const page = await wieldOwnerFetch(FIXTURE_OWNER, undefined);

    expect(page.items).toHaveLength(2);
    const opened = page.items.find((i) => i.tokenId === "903")!;
    expect(opened.computedMetadataId).toBe("68ec8601504fbd444de3b7e8");
    expect(opened.metadata).toEqual({
      name: "TINY LEGENDS 2 #3",
      imageUrl:
        "https://vibechain.com/api/proxy?url=https%3A%2F%2Fimagedelivery.net%2Fg4iQ0bIzMZrjFMgjAnSGfw%2Ffd923990-a9f5-4af0-c67d-3a2b45f40500%2Fpublic",
      traits: [],
      wear: "0.8712593853",
      foil: "Normal",
    });
  });

  it("leaves computedMetadataId/metadata undefined for a minted (unopened) row, without throwing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => realShapedBoxesResponse(),
      }),
    );

    const wieldOwnerFetch = createWieldOwnerFetch("test-key");
    const page = await wieldOwnerFetch(FIXTURE_OWNER, undefined);

    const unopened = page.items.find((i) => i.tokenId === "921")!;
    expect(unopened.computedMetadataId).toBeUndefined();
    expect(unopened.metadata).toBeUndefined();
  });

  it("sends the API-KEY header and paginates via cursor", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ boxes: [], nextCursor: "page2" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const wieldOwnerFetch = createWieldOwnerFetch("real-secret-key");
    const page = await wieldOwnerFetch(FIXTURE_OWNER, "page1");

    expect(page.nextCursor).toBe("page2");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(url as string).searchParams.get("cursor")).toBe("page1");
    expect((init as RequestInit).headers).toMatchObject({
      "API-KEY": "real-secret-key",
    });
  });

  it("throws (never returns a silently-empty page) on a non-ok response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        text: async () => "unauthorized",
      }),
    );
    const wieldOwnerFetch = createWieldOwnerFetch("bad-key");
    await expect(wieldOwnerFetch(FIXTURE_OWNER, undefined)).rejects.toThrow(
      /401/,
    );
  });
});
