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
    const { lookup } = stubLookup(["0xaaaa000000000000000000000000000000aaaa"]);
    const result = await resolveVerifiedCaller("did:privy:abc", lookup);
    expect(result).toEqual({
      userId: "did:privy:abc",
      wallets: ["0xaaaa000000000000000000000000000000aaaa"],
    });
  });

  it("degrades to wallets: [] (never throws, never fails the whole verification) when the lookup rejects", async () => {
    const { lookup } = stubLookup(() => {
      throw new Error("Privy rate limit exceeded (429)");
    });
    const result = await resolveVerifiedCaller("did:privy:abc", lookup);
    expect(result).toEqual({ userId: "did:privy:abc", wallets: [] });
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

  it("resolves every linked account of type 'wallet', lowercased", async () => {
    const { createPrivyUserLookup } = await import("../privyVerifier");
    const lookup = createPrivyUserLookup(
      fakeClient([
        { type: "email", address: "irrelevant@example.test" },
        { type: "wallet", address: "0xAAAA000000000000000000000000000000AAAA" },
        { type: "wallet", address: "0xBBBB000000000000000000000000000000BBBB" },
      ]) as never,
    );
    const wallets = await lookup.getLinkedWallets("did:privy:abc");
    expect(wallets).toEqual([
      "0xaaaa000000000000000000000000000000aaaa",
      "0xbbbb000000000000000000000000000000bbbb",
    ]);
  });

  it("includes BOTH embedded and external wallet-type linked accounts (never filtered by walletClientType)", async () => {
    const { createPrivyUserLookup } = await import("../privyVerifier");
    const lookup = createPrivyUserLookup(
      fakeClient([
        {
          type: "wallet",
          address: "0xcccc000000000000000000000000000000cccc",
          walletClientType: "privy", // embedded
        },
        {
          type: "wallet",
          address: "0xdddd000000000000000000000000000000dddd",
          walletClientType: "metamask", // external
        },
      ]) as never,
    );
    const wallets = await lookup.getLinkedWallets("did:privy:abc");
    expect(wallets).toEqual([
      "0xcccc000000000000000000000000000000cccc",
      "0xdddd000000000000000000000000000000dddd",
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
    const dup = "0xeeee000000000000000000000000000000eeee";
    const accounts = [
      { type: "wallet", address: dup },
      { type: "wallet", address: dup.toUpperCase() }, // same address, different case
      ...Array.from({ length: IDENTITY_MAX_WALLETS + 5 }, (_, i) => ({
        type: "wallet",
        address: `0x${String(i).padStart(40, "0")}`,
      })),
    ];
    const lookup = createPrivyUserLookup(fakeClient(accounts) as never);
    const wallets = await lookup.getLinkedWallets("did:privy:abc");
    expect(wallets.length).toBeLessThanOrEqual(IDENTITY_MAX_WALLETS);
    expect(new Set(wallets).size).toBe(wallets.length);
  });
});
