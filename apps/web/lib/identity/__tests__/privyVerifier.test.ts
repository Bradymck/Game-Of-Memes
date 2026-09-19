// @vitest-environment node
//
// Review finding #2 (BLOCKER): `privyVerifier.ts` imports the real
// `@privy-io/server-auth` package directly, which — per `route.test.ts`'s
// own top comment — refuses to load under this project's default `jsdom`
// test environment. This file overrides the environment to `node` (a
// per-file Vitest pragma) so it can exercise the real module without
// touching the network: `createPrivyVerifier`'s THIRD argument is an
// injectable `PrivyUserLookup`, so `client.verifyAuthToken`/`getUser` are
// never actually called here — see `privyVerifier.ts`'s own doc comment
// for why the lookup is its own injectable seam.
import { describe, expect, it, vi } from "vitest";
import {
  createPrivyVerifier,
  resolveVerifiedCaller,
  PrivyLookupFailedError,
  type PrivyUserLookup,
} from "../privyVerifier";

/**
 * `createPrivyVerifier` always constructs a real `PrivyClient` internally
 * (cheap — no network call at construction time) and calls its real
 * `verifyAuthToken`, which WILL reject/throw for any token that isn't a
 * genuine, correctly-signed Privy JWT. Every test below passes a
 * deliberately invalid token and asserts `verify()` returns `null` —
 * this pins the fail-closed behavior on a bad/absent Privy token without
 * ever needing a real Privy app or a real login (per this stage's hard
 * rule: "the Privy-verified path is unit-tested with stubs, never a real
 * login").
 */
const INVALID_TOKEN = "not-a-real-privy-token";

function stubLookup(wallets: string[] | (() => Promise<string[]>)): {
  lookup: PrivyUserLookup;
  getLinkedWallets: ReturnType<typeof vi.fn>;
} {
  const getLinkedWallets = vi.fn(
    typeof wallets === "function" ? wallets : async () => wallets,
  );
  return { lookup: { getLinkedWallets }, getLinkedWallets };
}

describe("createPrivyVerifier", () => {
  it("returns null for an invalid Privy token without ever calling the wallet lookup", async () => {
    const { lookup, getLinkedWallets } = stubLookup([]);
    const verifier = createPrivyVerifier("app-id", "app-secret", lookup);
    const result = await verifier.verify(INVALID_TOKEN);
    expect(result).toBeNull();
    expect(getLinkedWallets).not.toHaveBeenCalled();
  });

  // The wallet-resolution/degradation logic for a VERIFIED token (the
  // part `verify()` cannot reach in a stub-only test, since faking
  // `client.verifyAuthToken`'s success would require either a real Privy
  // app or reaching into SDK internals) is extracted into
  // `resolveVerifiedCaller` specifically so it's independently testable
  // — covered directly below.
});

describe("resolveVerifiedCaller (review finding #2, BLOCKER)", () => {
  it("returns the resolved wallets for a successful lookup", async () => {
    const { lookup } = stubLookup([
      "0xaaaa00000000000000000000000000000000aaaa",
    ]);
    const result = await resolveVerifiedCaller("did:privy:abc", lookup);
    expect(result).toEqual({
      userId: "did:privy:abc",
      wallets: ["0xaaaa00000000000000000000000000000000aaaa"],
    });
  });

  // Residual 4 (LOW, fixed): this used to degrade to `wallets: []`
  // (never throwing) — silently treating a real, verified user exactly
  // like a wallet-less guest whenever Privy's wallet API had a transient
  // hiccup. It now throws a typed `PrivyLookupFailedError` instead, so
  // `handleIdentityRequest.ts` can surface a distinct, retryable 503
  // rather than minting a guest-shaped identity for a real holder.
  it("REGRESSION (residual 4): throws PrivyLookupFailedError (never degrades to wallets: []) when the lookup rejects", async () => {
    const { lookup } = stubLookup(() => {
      throw new Error("Privy rate limit exceeded (429)");
    });
    await expect(
      resolveVerifiedCaller("did:privy:abc", lookup),
    ).rejects.toThrow(PrivyLookupFailedError);
    await expect(
      resolveVerifiedCaller("did:privy:abc", lookup),
    ).rejects.toMatchObject({ userId: "did:privy:abc" });
  });

  it("returns wallets: [] for a user with no linked wallet (never an error)", async () => {
    const { lookup } = stubLookup([]);
    const result = await resolveVerifiedCaller("did:privy:abc", lookup);
    expect(result).toEqual({ userId: "did:privy:abc", wallets: [] });
  });
});

describe("createPrivyUserLookup (review finding #2, BLOCKER)", () => {
  // A fake shaped exactly like the one real call this module makes
  // (`client.getUser(userId) -> {linkedAccounts}`) — never a real
  // `PrivyClient`.
  function fakeClient(linkedAccounts: unknown[]): {
    getUser: (userId: string) => Promise<{ linkedAccounts: unknown[] }>;
  } {
    return { getUser: async () => ({ linkedAccounts }) };
  }

  it("resolves every ethereum wallet-type linked account, lowercased", async () => {
    const { createPrivyUserLookup } = await import("../privyVerifier");
    const lookup = createPrivyUserLookup(
      fakeClient([
        { type: "email", address: "irrelevant@example.test" },
        {
          type: "wallet",
          chainType: "ethereum",
          address: "0xAAAA00000000000000000000000000000000AAAA",
        },
        {
          type: "wallet",
          chainType: "ethereum",
          address: "0xBBBB00000000000000000000000000000000BBBB",
        },
      ]) as never,
    );
    const wallets = await lookup.getLinkedWallets("did:privy:abc");
    expect(wallets).toEqual([
      "0xaaaa00000000000000000000000000000000aaaa",
      "0xbbbb00000000000000000000000000000000bbbb",
    ]);
  });

  it("includes BOTH embedded and external ethereum wallet-type linked accounts (never filtered by walletClientType)", async () => {
    const { createPrivyUserLookup } = await import("../privyVerifier");
    const lookup = createPrivyUserLookup(
      fakeClient([
        {
          type: "wallet",
          chainType: "ethereum",
          address: "0xcccc00000000000000000000000000000000cccc",
          walletClientType: "privy", // embedded
        },
        {
          type: "wallet",
          chainType: "ethereum",
          address: "0xdddd00000000000000000000000000000000dddd",
          walletClientType: "metamask", // external
        },
      ]) as never,
    );
    const wallets = await lookup.getLinkedWallets("did:privy:abc");
    expect(wallets).toEqual([
      "0xcccc00000000000000000000000000000000cccc",
      "0xdddd00000000000000000000000000000000dddd",
    ]);
  });

  it("returns [] for a user with no linked wallet at all (email/social-only login — never an error)", async () => {
    const { createPrivyUserLookup } = await import("../privyVerifier");
    const lookup = createPrivyUserLookup(
      fakeClient([{ type: "email", address: "x@example.test" }]) as never,
    );
    expect(await lookup.getLinkedWallets("did:privy:abc")).toEqual([]);
  });

  it("dedupes and caps at IDENTITY_MAX_WALLETS", async () => {
    const { createPrivyUserLookup } = await import("../privyVerifier");
    const { IDENTITY_MAX_WALLETS } = await import("@gom/protocol");
    const dup = "0xeeee00000000000000000000000000000000eeee";
    const accounts = [
      { type: "wallet", chainType: "ethereum", address: dup },
      { type: "wallet", chainType: "ethereum", address: dup.toUpperCase() }, // same address, different case
      ...Array.from({ length: IDENTITY_MAX_WALLETS + 5 }, (_, i) => ({
        type: "wallet",
        chainType: "ethereum",
        address: `0x${String(i).padStart(40, "0")}`,
      })),
    ];
    const lookup = createPrivyUserLookup(fakeClient(accounts) as never);
    const wallets = await lookup.getLinkedWallets("did:privy:abc");
    expect(wallets.length).toBeLessThanOrEqual(IDENTITY_MAX_WALLETS);
    expect(new Set(wallets).size).toBe(wallets.length);
  });

  // Residual 1 (HIGH): the actual bug this fixes — a non-EVM linked
  // wallet must never occupy one of the `IDENTITY_MAX_WALLETS` slots,
  // regardless of how many precede the one real EVM wallet.
  describe("residual 1: non-EVM (e.g. Solana) linked wallets never evict an EVM one", () => {
    it("keeps the single EVM wallet when 5 Solana wallets precede it (5 Solana + 1 EVM -> wallets = [that EVM])", async () => {
      const { createPrivyUserLookup } = await import("../privyVerifier");
      const { IDENTITY_MAX_WALLETS } = await import("@gom/protocol");
      expect(IDENTITY_MAX_WALLETS).toBe(5);

      const evmAddress = "0xf00d00000000000000000000000000000000f00d".slice(
        0,
        42,
      );
      const solanaWallets = Array.from({ length: 5 }, (_, i) => ({
        type: "wallet",
        chainType: "solana",
        // Solana addresses are base58, never 0x-prefixed hex — this is a
        // realistic (if abbreviated) shape.
        address: `SoLwALLeT${i}11111111111111111111111111111`,
      }));
      const lookup = createPrivyUserLookup(
        fakeClient([
          ...solanaWallets,
          { type: "wallet", chainType: "ethereum", address: evmAddress },
        ]) as never,
      );
      const wallets = await lookup.getLinkedWallets("did:privy:abc");
      expect(wallets).toEqual([evmAddress.toLowerCase()]);
    });

    it("drops a malformed address even when chainType claims ethereum", async () => {
      const { createPrivyUserLookup } = await import("../privyVerifier");
      const lookup = createPrivyUserLookup(
        fakeClient([
          { type: "wallet", chainType: "ethereum", address: "not-an-address" },
          {
            type: "wallet",
            chainType: "ethereum",
            address: "0xaaaa00000000000000000000000000000000aaaa",
          },
        ]) as never,
      );
      const wallets = await lookup.getLinkedWallets("did:privy:abc");
      expect(wallets).toEqual(["0xaaaa00000000000000000000000000000000aaaa"]);
    });

    it("caps at the first 5 EVM wallets when more than 5 are linked, ignoring interleaved Solana wallets entirely", async () => {
      const { createPrivyUserLookup } = await import("../privyVerifier");
      const { IDENTITY_MAX_WALLETS } = await import("@gom/protocol");
      const evmWallets = Array.from(
        { length: IDENTITY_MAX_WALLETS + 3 },
        (_, i) => ({
          type: "wallet",
          chainType: "ethereum",
          address: `0x${String(i).padStart(40, "0")}`,
        }),
      );
      const solanaWallets = Array.from({ length: 3 }, (_, i) => ({
        type: "wallet",
        chainType: "solana",
        address: `SoLwALLeT${i}11111111111111111111111111111`,
      }));
      // Interleave so a Solana entry sits BEFORE the 6th+ EVM wallet —
      // proving those are skipped for being non-EVM, not merely for
      // arriving after the cap was already reached by earlier EVM ones.
      const lookup = createPrivyUserLookup(
        fakeClient([
          ...evmWallets.slice(0, 5),
          solanaWallets[0]!,
          ...evmWallets.slice(5),
          ...solanaWallets.slice(1),
        ]) as never,
      );
      const wallets = await lookup.getLinkedWallets("did:privy:abc");
      expect(wallets).toEqual(
        evmWallets.slice(0, IDENTITY_MAX_WALLETS).map((w) => w.address),
      );
    });
  });
});
