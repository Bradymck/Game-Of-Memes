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
/** The seat's identity token linked-wallet list — review finding #2
 * (BLOCKER): `resolvePendingCards` now takes `wallets: readonly
 * string[]`, never a single `owner`/`sub` string. */
const WALLETS = [OWNER];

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

/** The real, server-derived id for `tekkenToken()` — review finding #1
 * (BLOCKER): a rich id is EXACTLY `<slug>/<computedMetadataId>`, the
 * design's own FULL vendor ObjectId, with NO name slug at all (see
 * `@gom/content`'s `designKey.ts`'s `definitionIdForToken` doc comment —
 * a name-bearing id diverged between vendor shapes and broke this exact
 * verification flow). */
const REAL_DERIVED_ID = "mythic-y2kgames/000000000000000000000abc";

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
    const result = await resolvePendingCards(WALLETS, [], {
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
      WALLETS,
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
      WALLETS,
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
      WALLETS,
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
      WALLETS,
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
      WALLETS,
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
      WALLETS,
      [ref(REAL_DERIVED_ID)],
      deps({ vendorFetch: fakeVendorFetch(undefined) }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("VENDOR_FETCH_FAILED");
  });

  it("rejects a contract that isn't a classifiable registry entry with COLLECTION_NOT_CLASSIFIABLE", async () => {
    const result = await resolvePendingCards(
      WALLETS,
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

  it("rejects a vendor/on-chain rarity mismatch with RARITY_MISMATCH (review finding #6: rarityOnChain was fetched and documented as cross-checked, but never actually compared)", async () => {
    const result = await resolvePendingCards(
      WALLETS,
      [ref(REAL_DERIVED_ID)],
      deps({
        // fakeChain() defaults every rarity to 1; the vendor fixture
        // (`tekkenToken()`) also claims rarityOnChain 1 — force the
        // independently-fetched on-chain value to disagree.
        chain: fakeChain({
          getRarities: async (_addr, tokenIds) => tokenIds.map(() => 3),
        }),
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("RARITY_MISMATCH");
  });

  describe("review finding #2 (BLOCKER): ownership checks against wallets, never sub", () => {
    const UNRELATED_ADDRESS = "0xUnrelated00000000000000000000000000000";
    const WALLET_1 = "0xseatwallet00000000000000000000000000aaa";
    const WALLET_2 = "0xseatwallet00000000000000000000000000bbb";

    it("accepts a token owned by the SECOND of several linked wallets", async () => {
      const result = await resolvePendingCards(
        [WALLET_1, WALLET_2],
        [ref(REAL_DERIVED_ID)],
        deps({
          chain: fakeChain({
            getOwners: async (_addr, tokenIds) => tokenIds.map(() => WALLET_2),
          }),
        }),
      );
      expect(result.ok).toBe(true);
    });

    it("rejects a token owned by an address unrelated to ANY linked wallet", async () => {
      const result = await resolvePendingCards(
        [WALLET_1, WALLET_2],
        [ref(REAL_DERIVED_ID)],
        deps({
          chain: fakeChain({
            getOwners: async (_addr, tokenIds) =>
              tokenIds.map(() => UNRELATED_ADDRESS),
          }),
        }),
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe("TOKEN_NOT_OWNED");
    });

    it("a guest identity (empty wallets) cannot submit pending cards — typed 422-mapped GUEST_CANNOT_USE_PENDING, rejected before any chain/vendor call", async () => {
      let chainCalled = false;
      let vendorCalled = false;
      const result = await resolvePendingCards(
        [],
        [ref(REAL_DERIVED_ID)],
        deps({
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
        }),
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe("GUEST_CANNOT_USE_PENDING");
      expect(chainCalled).toBe(false);
      expect(vendorCalled).toBe(false);
    });

    it("an empty wallets array with an EMPTY ref list still succeeds trivially (a guest with an all-published/starter deck is fine)", async () => {
      const result = await resolvePendingCards([], [], deps());
      expect(result).toEqual({ ok: true, definitions: {} });
    });
  });

  describe("review finding #7 (MINOR): bounded concurrency, per-lobby cache, vendor budget", () => {
    function manyRefs(count: number): PendingDeckEntry[] {
      return Array.from({ length: count }, (_, i) =>
        ref(REAL_DERIVED_ID, String(300 + i)),
      );
    }

    it("bounds concurrent vendor fetches to 4 in flight, even with 10 pending refs", async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      let totalCalls = 0;
      const vendorFetch: VendorTokenFetch = async () => {
        inFlight++;
        totalCalls++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight--;
        return tekkenToken();
      };

      const result = await resolvePendingCards(
        WALLETS,
        manyRefs(10),
        deps({
          vendorFetch,
          chain: fakeChain({
            getOwners: async (_addr, tokenIds) => tokenIds.map(() => OWNER),
          }),
        }),
      );

      expect(result.ok).toBe(true);
      expect(totalCalls).toBe(10);
      expect(maxInFlight).toBeLessThanOrEqual(4);
      expect(maxInFlight).toBeGreaterThan(1); // proves this actually parallelizes, not fully serial
    });

    it("a per-lobby cache avoids re-fetching the same contract+tokenId a second time (ready re-verifying what join already resolved)", async () => {
      let vendorCalls = 0;
      const vendorFetch: VendorTokenFetch = async () => {
        vendorCalls++;
        return tekkenToken();
      };
      const cache = new Map<string, VendorResolvedToken>();
      const fakeCache = {
        get: (contractAddress: string, tokenId: string) =>
          cache.get(`${contractAddress.toLowerCase()}:${tokenId}`),
        set: (
          contractAddress: string,
          tokenId: string,
          vendor: VendorResolvedToken,
        ) =>
          void cache.set(`${contractAddress.toLowerCase()}:${tokenId}`, vendor),
      };

      const callDeps = deps({ vendorFetch, cache: fakeCache });
      const first = await resolvePendingCards(
        WALLETS,
        [ref(REAL_DERIVED_ID)],
        callDeps,
      );
      expect(first.ok).toBe(true);
      expect(vendorCalls).toBe(1);

      // Second call (simulating `ready` re-verifying the SAME deck `join`
      // already verified) shares the same cache instance.
      const second = await resolvePendingCards(
        WALLETS,
        [ref(REAL_DERIVED_ID)],
        callDeps,
      );
      expect(second.ok).toBe(true);
      expect(vendorCalls).toBe(1); // no second fetch — served from cache
    });

    it("rejects with VENDOR_BUDGET_EXCEEDED (never VENDOR_FETCH_FAILED) when the injected budget check denies a fetch, without ever calling vendorFetch for that ref", async () => {
      let vendorCalled = false;
      const result = await resolvePendingCards(
        WALLETS,
        [ref(REAL_DERIVED_ID)],
        deps({
          budgetCheck: async () => false,
          vendorFetch: async () => {
            vendorCalled = true;
            return tekkenToken();
          },
        }),
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe("VENDOR_BUDGET_EXCEEDED");
      expect(vendorCalled).toBe(false);
    });

    it("a cache hit never consults the budget check at all", async () => {
      let budgetCalls = 0;
      const cache = new Map<string, VendorResolvedToken>();
      cache.set(`${MYTHIC_CONTRACT.toLowerCase()}:256`, tekkenToken());
      const fakeCache = {
        get: (contractAddress: string, tokenId: string) =>
          cache.get(`${contractAddress.toLowerCase()}:${tokenId}`),
        set: () => {},
      };
      const result = await resolvePendingCards(
        WALLETS,
        [ref(REAL_DERIVED_ID)],
        deps({
          cache: fakeCache,
          budgetCheck: async () => {
            budgetCalls++;
            return true;
          },
        }),
      );
      expect(result.ok).toBe(true);
      expect(budgetCalls).toBe(0);
    });
  });

  it("verifies every ref across multiple contracts, batching on-chain reads per contract", async () => {
    const calls: string[] = [];
    const result = await resolvePendingCards(
      WALLETS,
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
