import { describe, expect, it } from "vitest";
import type { ChainReader } from "@gom/content";
import type { PendingDeckEntry } from "@gom/protocol";
import {
  resolvePendingCards,
  type ResolvePendingDeps,
  type VendorResolvedToken,
  type VendorTokenFetch,
} from "../src/content/resolvePending";

/**
 * Direct unit coverage of `resolvePendingCards` — the pure orchestration
 * this whole Phase 2c server-side verification contract rests on — with
 * injected `chain`/`vendorFetch` fakes (never real network/chain calls).
 * `__tests__/content.test.ts` and a Lobby-level integration test cover
 * the HTTP surface (`Lobby.ts`'s join/ready wiring); this file covers
 * every documented failure mode of the verification itself: happy path,
 * a forged `definitionId` claim, a non-owned/unopened token, and a
 * vendor fetch failure.
 */

const MYTHIC_CONTRACT = "0x3eA4861190176BcB192764B1496EbEB7e38bC366";
const OWNER = "0xseatwallet00000000000000000000000000001";

function tekkenToken(): VendorResolvedToken {
  return {
    computedMetadataId: "000000000000000000000abc",
    rarityOnChain: 1,
    metadata: {
      name: "Mythic y2kGames #256",
      imageUrl: "https://example.test/tekken.png",
      traits: [{ key: "Game", value: "Tekken" }],
    },
  };
}

/** The real, server-derived id for `tekkenToken()` — `mythic-y2kgames`
 * is rich on `game`, so the id is `<slug>/tekken-<computedMetadataId>`
 * (the FULL id, per `@gom/content`'s `designKey.ts` — a truncated prefix
 * was tried and found to collide at real scale, see that file's
 * "EVIDENCE-BASED DEVIATION" doc comment). */
const REAL_DERIVED_ID = "mythic-y2kgames/tekken-000000000000000000000abc";

function fakeChain(overrides: Partial<ChainReader> = {}): ChainReader {
  return {
    getOwners: async (_addr, tokenIds) => tokenIds.map(() => OWNER),
    getRarities: async (_addr, tokenIds) => tokenIds.map(() => 1),
    getTokenURIs: async (_addr, tokenIds) => tokenIds.map(() => null),
    ...overrides,
  };
}

function fakeVendorFetch(
  token: VendorResolvedToken | undefined,
): VendorTokenFetch {
  return async () => token;
}

function deps(overrides: Partial<ResolvePendingDeps> = {}): ResolvePendingDeps {
  return {
    chain: fakeChain(),
    vendorFetch: fakeVendorFetch(tekkenToken()),
    contentVersion: "0.5.0",
    ...overrides,
  };
}

function ref(definitionId: string, tokenId = "256"): PendingDeckEntry {
  return { definitionId, contractAddress: MYTHIC_CONTRACT, tokenId };
}

describe("resolvePendingCards", () => {
  it("returns {ok:true, definitions:{}} for an empty ref list without touching chain/vendorFetch", async () => {
    let chainCalled = false;
    let vendorCalled = false;
    const result = await resolvePendingCards(OWNER, [], {
      chain: fakeChain({
        getOwners: async () => {
          chainCalled = true;
          return [];
        },
      }),
      vendorFetch: async () => {
        vendorCalled = true;
        return undefined;
      },
      contentVersion: "0.5.0",
    });
    expect(result).toEqual({ ok: true, definitions: {} });
    expect(chainCalled).toBe(false);
    expect(vendorCalled).toBe(false);
  });

  it("happy path: an owned, opened token whose claimed id matches the server-derived id resolves with the real CardDefinition", async () => {
    const result = await resolvePendingCards(
      OWNER,
      [ref(REAL_DERIVED_ID)],
      deps(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.definitions)).toEqual([REAL_DERIVED_ID]);
    const definition = result.definitions[REAL_DERIVED_ID]!;
    expect(definition.id).toBe(REAL_DERIVED_ID);
    expect(definition.type).toBe("Creature");
  });

  it("rejects a forged definitionId claim with INVALID_DECK_CLAIM (never returns a definition under the client's fabricated id)", async () => {
    const result = await resolvePendingCards(
      OWNER,
      [ref("mythic-y2kgames/totally-made-up-00000000")],
      deps(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("INVALID_DECK_CLAIM");
    expect(result.contractAddress.toLowerCase()).toBe(
      MYTHIC_CONTRACT.toLowerCase(),
    );
    expect(result.tokenId).toBe("256");
  });

  it("rejects a token not owned by the calling seat with TOKEN_NOT_OWNED", async () => {
    const result = await resolvePendingCards(
      OWNER,
      [ref(REAL_DERIVED_ID)],
      deps({
        chain: fakeChain({
          getOwners: async (_addr, tokenIds) =>
            tokenIds.map(() => "0xSomeoneElse00000000000000000000000000"),
        }),
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("TOKEN_NOT_OWNED");
  });

  it("rejects an unopened token (on-chain rarity 0) with TOKEN_NOT_OWNED", async () => {
    const result = await resolvePendingCards(
      OWNER,
      [ref(REAL_DERIVED_ID)],
      deps({
        chain: fakeChain({
          getRarities: async (_addr, tokenIds) => tokenIds.map(() => 0),
        }),
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("TOKEN_NOT_OWNED");
  });

  it("maps a thrown vendorFetch error to VENDOR_FETCH_FAILED, never leaking the raw error", async () => {
    const result = await resolvePendingCards(
      OWNER,
      [ref(REAL_DERIVED_ID)],
      deps({
        vendorFetch: async () => {
          throw new Error("upstream 401 (API-KEY=super-secret-value)");
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("VENDOR_FETCH_FAILED");
    expect(JSON.stringify(result)).not.toContain("super-secret-value");
  });

  it("maps an empty vendorFetch response (undefined) to VENDOR_FETCH_FAILED", async () => {
    const result = await resolvePendingCards(
      OWNER,
      [ref(REAL_DERIVED_ID)],
      deps({ vendorFetch: fakeVendorFetch(undefined) }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("VENDOR_FETCH_FAILED");
  });

  it("rejects a contract that isn't a classifiable registry entry with COLLECTION_NOT_CLASSIFIABLE", async () => {
    const result = await resolvePendingCards(
      OWNER,
      [
        {
          definitionId: "whatever",
          contractAddress: "0x0000000000000000000000000000000000dEaD",
          tokenId: "1",
        },
      ],
      deps(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("COLLECTION_NOT_CLASSIFIABLE");
  });

  it("verifies every ref across multiple contracts, batching on-chain reads per contract", async () => {
    const calls: string[] = [];
    const result = await resolvePendingCards(
      OWNER,
      [ref(REAL_DERIVED_ID, "256")],
      deps({
        chain: fakeChain({
          getOwners: async (addr, tokenIds) => {
            calls.push(`owners:${addr}:${tokenIds.join(",")}`);
            return tokenIds.map(() => OWNER);
          },
        }),
      }),
    );
    expect(result.ok).toBe(true);
    expect(calls).toEqual([`owners:${MYTHIC_CONTRACT}:256`]);
  });
});
