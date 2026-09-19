import { describe, expect, it } from "vitest";
import {
  IDENTITY_MAX_TTL_SECONDS,
  IDENTITY_MAX_WALLETS,
  WALLET_ADDRESS_PATTERN,
  extractBearerToken,
  mintIdentity,
  verifyIdentity,
  verifyIdentityFromRequest,
  type IdentityPayload,
} from "../src/auth/identity";
import {
  IDENTITY_MAX_WALLETS as LOBBY_IDENTITY_MAX_WALLETS,
  WALLET_ADDRESS_PATTERN as LOBBY_WALLET_ADDRESS_PATTERN,
} from "../src/lobby";

const SECRET = "test-secret-do-not-use-in-prod";
const AUD = "gom-lobby" as const;

// Residual 3: `exp - iat` must fit under `IDENTITY_MAX_TTL_SECONDS`
// (600s) — the default fixture below (`iat: 500, exp: 1100`, a 600s TTL)
// sits exactly at that ceiling, checked at `nowSeconds: 1000` (between
// `iat` and `exp`) throughout this file's existing tests.
function identityPayload(
  overrides: Partial<IdentityPayload> = {},
): IdentityPayload {
  return {
    sub: "0xabc",
    wallets: [],
    iat: 500,
    exp: 1_100,
    aud: AUD,
    typ: "identity",
    ...overrides,
  };
}

// Review finding #2 (BLOCKER): `auth/identity.ts`'s hand-written
// `IdentityPayload` interface duplicates `lobby.ts`'s zod-schema-derived
// one rather than importing it (see that file's own doc comment on
// `IDENTITY_MAX_WALLETS`) — pin the two constants equal so they can never
// silently drift apart.
it("auth/identity.ts's IDENTITY_MAX_WALLETS matches lobby.ts's IdentityPayloadSchema bound", () => {
  expect(IDENTITY_MAX_WALLETS).toBe(LOBBY_IDENTITY_MAX_WALLETS);
});

// Residual 2 (MEDIUM): same drift-prevention reasoning as the constant
// pinned above, for the wallet-address-format pattern the two files
// ALSO independently duplicate.
it("auth/identity.ts's WALLET_ADDRESS_PATTERN matches lobby.ts's IdentityPayloadSchema pattern", () => {
  expect(WALLET_ADDRESS_PATTERN.source).toBe(
    LOBBY_WALLET_ADDRESS_PATTERN.source,
  );
  expect(WALLET_ADDRESS_PATTERN.flags).toBe(LOBBY_WALLET_ADDRESS_PATTERN.flags);
});

describe("mintIdentity / verifyIdentity", () => {
  it("mints an identity token that verifies successfully before expiry", async () => {
    const payload = identityPayload();
    const token = await mintIdentity(payload, SECRET);
    expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
      ok: true,
      payload,
    });
  });

  it("rejects at/after exp", async () => {
    const payload = identityPayload({ exp: 1_000 });
    const token = await mintIdentity(payload, SECRET);
    expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
      ok: false,
      reason: "EXPIRED",
    });
    expect(await verifyIdentity(token, SECRET, 1_001)).toEqual({
      ok: false,
      reason: "EXPIRED",
    });
  });

  it("rejects a token signed with a different secret", async () => {
    const token = await mintIdentity(identityPayload(), SECRET);
    expect(
      await verifyIdentity(token, "a-completely-different-secret", 1_000),
    ).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });

  it("rejects a malformed token", async () => {
    expect(await verifyIdentity("not-a-real-token", SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
    });
  });

  // Domain separation, the ticket-shaped direction: a match ticket's
  // payload (different claim names AND a different `aud`) must never
  // verify as identity.
  it("rejects a well-signed match-ticket-shaped payload", async () => {
    const ticketShaped = {
      matchId: "m1",
      playerId: "p1",
      jti: "jti-1",
      exp: 2_000,
      aud: "gom-match",
    };
    const token = await mintIdentity(
      ticketShaped as unknown as IdentityPayload,
      SECRET,
    );
    expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
    });
  });

  // Finding 9: `typ` is an explicit, deliberate domain tag — checked on
  // verify — not merely an incidental side effect of `sub`/`aud` shape
  // differing from some other payload signed with the SAME secret (e.g.
  // `apps/web/lib/identity/guestCookie.ts`'s dev-guest cookie, which reuses
  // `LOBBY_IDENTITY_SECRET`). A well-signed, otherwise-valid identity
  // payload whose `typ` was tampered/omitted must never verify.
  it("rejects a well-signed payload with the wrong typ", async () => {
    const wrongTyp = { ...identityPayload(), typ: "guest-cookie" };
    const token = await mintIdentity(
      wrongTyp as unknown as IdentityPayload,
      SECRET,
    );
    expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
    });
  });

  it("rejects an empty sub", async () => {
    const token = await mintIdentity(identityPayload({ sub: "" }), SECRET);
    expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
    });
  });

  describe("review finding #2 (BLOCKER): wallets field", () => {
    it("round-trips a non-empty wallets array through mint/verify", async () => {
      const payload = identityPayload({
        wallets: ["0xaaaa00000000000000000000000000000000aaaa"],
      });
      const token = await mintIdentity(payload, SECRET);
      expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
        ok: true,
        payload,
      });
    });

    it("rejects a payload with no wallets field at all (never silently defaults to [])", async () => {
      const { wallets: _wallets, ...noWallets } = identityPayload();
      const token = await mintIdentity(
        noWallets as unknown as IdentityPayload,
        SECRET,
      );
      expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
        ok: false,
        reason: "MALFORMED",
      });
    });

    it("rejects a wallets array exceeding IDENTITY_MAX_WALLETS", async () => {
      const tooMany = Array.from(
        { length: IDENTITY_MAX_WALLETS + 1 },
        (_, i) => `0x${String(i).padStart(40, "0")}`,
      );
      const token = await mintIdentity(
        identityPayload({ wallets: tooMany }),
        SECRET,
      );
      expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
        ok: false,
        reason: "MALFORMED",
      });
    });

    it("rejects a wallets array containing a non-string/empty entry", async () => {
      const token = await mintIdentity(
        identityPayload({ wallets: [""] }),
        SECRET,
      );
      expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
        ok: false,
        reason: "MALFORMED",
      });
    });

    it("accepts an empty wallets array (the guest case)", async () => {
      const payload = identityPayload({ sub: "guest:abc", wallets: [] });
      const token = await mintIdentity(payload, SECRET);
      expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
        ok: true,
        payload,
      });
    });

    // Residual 2 (MEDIUM): before this fix, `isValidWalletsField` only
    // checked "every entry is a non-empty string" — a wallets array
    // containing something that merely LOOKS like it could be an
    // address (or isn't one at all) still verified successfully.
    describe("residual 2: wallet address format guard", () => {
      it("rejects a non-hex, non-0x-prefixed wallets entry", async () => {
        const token = await mintIdentity(
          identityPayload({ wallets: ["not-an-address"] }),
          SECRET,
        );
        expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
          ok: false,
          reason: "MALFORMED",
        });
      });

      it("rejects a mixed-case/checksummed address (wallets must be lowercase)", async () => {
        const token = await mintIdentity(
          identityPayload({
            wallets: ["0xAAAA00000000000000000000000000000000AAAA"],
          }),
          SECRET,
        );
        expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
          ok: false,
          reason: "MALFORMED",
        });
      });

      it("rejects a wallets entry that is one hex digit short of 40", async () => {
        const token = await mintIdentity(
          identityPayload({
            wallets: ["0xaaaa0000000000000000000000000000000aaaa"], // 39 hex digits
          }),
          SECRET,
        );
        expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
          ok: false,
          reason: "MALFORMED",
        });
      });

      it("accepts a well-formed lowercase 0x + 40-hex wallets entry", async () => {
        const payload = identityPayload({
          wallets: ["0xaaaa00000000000000000000000000000000aaaa"],
        });
        const token = await mintIdentity(payload, SECRET);
        expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
          ok: true,
          payload,
        });
      });
    });
  });

  // Residual 3: `exp` alone was never a real ceiling — `verifyIdentity`
  // now also rejects an `iat` claimed too far in the future and a token
  // whose lifetime exceeds `IDENTITY_MAX_TTL_SECONDS`, EVEN THOUGH `exp`
  // itself hasn't arrived yet (these all currently pass on unpatched
  // `verifyIdentity`, which only ever checked `exp <= nowSeconds`).
  describe("residual 3: iat/TTL discipline", () => {
    it("rejects an iat claimed far in the future", async () => {
      // now=1000; iat=10000 is nowhere near "clock skew", it's a bogus claim.
      const payload = identityPayload({ iat: 10_000, exp: 10_100 });
      const token = await mintIdentity(payload, SECRET);
      expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
        ok: false,
        reason: "IAT_INVALID",
      });
    });

    it("rejects a token whose exp - iat exceeds the max TTL", async () => {
      const payload = identityPayload({
        iat: 500,
        exp: 500 + IDENTITY_MAX_TTL_SECONDS + 1,
      });
      const token = await mintIdentity(payload, SECRET);
      expect(await verifyIdentity(token, SECRET, 500)).toEqual({
        ok: false,
        reason: "TTL_EXCEEDED",
      });
    });

    it("accepts a token exactly at the max TTL boundary", async () => {
      const payload = identityPayload({
        iat: 500,
        exp: 500 + IDENTITY_MAX_TTL_SECONDS,
      });
      const token = await mintIdentity(payload, SECRET);
      expect(await verifyIdentity(token, SECRET, 500)).toEqual({
        ok: true,
        payload,
      });
    });

    it("respects a caller-supplied maxTtlSeconds override", async () => {
      const payload = identityPayload({ iat: 500, exp: 500 + 120 });
      const token = await mintIdentity(payload, SECRET);
      // 120s TTL is well under the default 600s ceiling, but exceeds a
      // caller-supplied 60s override.
      expect(await verifyIdentity(token, SECRET, 500, 60)).toEqual({
        ok: false,
        reason: "TTL_EXCEEDED",
      });
    });
  });
});

describe("extractBearerToken", () => {
  it("extracts the token from a well-formed Authorization header", () => {
    const req = new Request("http://test/x", {
      headers: { Authorization: "Bearer abc.def" },
    });
    expect(extractBearerToken(req)).toBe("abc.def");
  });

  it("returns null when the header is missing", () => {
    expect(extractBearerToken(new Request("http://test/x"))).toBeNull();
  });

  it("returns null for a header with no Bearer prefix", () => {
    const req = new Request("http://test/x", {
      headers: { Authorization: "abc.def" },
    });
    expect(extractBearerToken(req)).toBeNull();
  });
});

describe("verifyIdentityFromRequest", () => {
  it("returns the verified playerId for a valid bearer token", async () => {
    // `verifyIdentityFromRequest` checks expiry against the REAL wall
    // clock (`Date.now()`), unlike the other tests in this file which
    // pass an explicit `nowSeconds` to `verifyIdentity` directly — so this
    // one needs a genuinely-in-the-future `exp`, not `identityPayload()`'s
    // fixed 1970-era default.
    const now = Math.floor(Date.now() / 1000);
    const token = await mintIdentity(
      identityPayload({
        sub: "p1",
        wallets: ["0xbbbb00000000000000000000000000000000bbbb"],
        iat: now,
        exp: now + 300,
      }),
      SECRET,
    );
    const req = new Request("http://test/x", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(await verifyIdentityFromRequest(req, SECRET)).toEqual({
      ok: true,
      playerId: "p1",
      wallets: ["0xbbbb00000000000000000000000000000000bbbb"],
    });
  });

  it("returns 401 when the Authorization header is missing", async () => {
    const result = await verifyIdentityFromRequest(
      new Request("http://test/x"),
      SECRET,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(401);
  });

  it("returns 401 for an invalid token", async () => {
    const req = new Request("http://test/x", {
      headers: { Authorization: "Bearer garbage" },
    });
    const result = await verifyIdentityFromRequest(req, SECRET);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(401);
  });
});
