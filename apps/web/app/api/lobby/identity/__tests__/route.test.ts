// Tests import the testable core directly from `lib/identity/
// handleIdentityRequest.ts`, NOT `../route` — `route.ts` also pulls in
// `@privy-io/server-auth` (for its real, non-test `POST` handler), which
// actively refuses to load under this project's default `jsdom` test
// environment ("cannot be used in a browser environment"); the core
// module has no such dependency (`PrivyVerifier` is imported there as a
// type only), so these tests run in plain jsdom like everything else.
import { NextRequest } from "next/server";
import { verifyIdentity } from "@gom/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleIdentityRequest } from "@/lib/identity/handleIdentityRequest";
import type { PrivyVerifier } from "@/lib/identity/privyVerifier";
// Residual 4: imported from the dependency-free leaf module (never
// `@/lib/identity/privyVerifier` as a value) — see that module's own
// doc comment for why (this test file has no `@vitest-environment node`
// override, unlike `privyVerifier.test.ts`).
import { PrivyLookupFailedError } from "@/lib/identity/privyLookupError";
import {
  CAPACITY,
  resetRateLimitStateForTests,
} from "@/lib/identity/rateLimit";
import { GUEST_COOKIE_NAME, resolveGuestId } from "@/lib/identity/guestCookie";

const SECRET = "test-only-lobby-identity-secret";

function stubVerifier(
  result: { userId: string; wallets?: string[] } | null,
): PrivyVerifier {
  return {
    verify: vi
      .fn()
      .mockResolvedValue(
        result
          ? { userId: result.userId, wallets: result.wallets ?? [] }
          : null,
      ),
  };
}

function makeRequest(
  opts: {
    authorization?: string;
    cookie?: string;
    ip?: string;
    /** Finding 5: a trusted platform header — takes priority over
     * `x-forwarded-for` below. */
    vercelForwardedFor?: string;
    realIp?: string;
    /** Finding 5: the raw `X-Forwarded-For` chain, comma-separated, when a
     * test needs more than one hop (the plain `ip` option above is a
     * single-hop convenience). Ignored if `ip` is also given. */
    forwardedForChain?: string;
    url?: string;
  } = {},
): NextRequest {
  const headers = new Headers();
  if (opts.authorization) headers.set("authorization", opts.authorization);
  if (opts.cookie) headers.set("cookie", opts.cookie);
  if (opts.vercelForwardedFor) {
    headers.set("x-vercel-forwarded-for", opts.vercelForwardedFor);
  }
  if (opts.realIp) headers.set("x-real-ip", opts.realIp);
  headers.set(
    "x-forwarded-for",
    opts.forwardedForChain ?? opts.ip ?? "203.0.113.5",
  );
  return new NextRequest(opts.url ?? "http://localhost/api/lobby/identity", {
    method: "POST",
    headers,
  });
}

/** This test's own fixed clock — every case passes `now` explicitly so
 * `iat`/`exp` assertions never race the real wall clock. */
const FIXED_NOW_MS = 1_700_000_000_000;
const DAY_MS = 24 * 60 * 60 * 1000;

describe("POST /api/lobby/identity", () => {
  const originalSecret = process.env.LOBBY_IDENTITY_SECRET;
  const originalDevFlag = process.env.NEXT_PUBLIC_PVP_DEV;
  const originalDevGuests = process.env.PVP_DEV_GUESTS;

  beforeEach(() => {
    process.env.LOBBY_IDENTITY_SECRET = SECRET;
    resetRateLimitStateForTests();
  });

  afterEach(() => {
    process.env.LOBBY_IDENTITY_SECRET = originalSecret;
    process.env.NEXT_PUBLIC_PVP_DEV = originalDevFlag;
    process.env.PVP_DEV_GUESTS = originalDevGuests;
  });

  it("mints a token that verifies against @gom/protocol's own verifyIdentity, using the verified Privy userId as sub", async () => {
    const verifier = stubVerifier({ userId: "did:privy:abc123" });
    const req = makeRequest({ authorization: "Bearer privy-access-token" });

    const res = await handleIdentityRequest(req, {
      verifier,
      now: () => FIXED_NOW_MS,
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      token: string;
      playerId: string;
      exp: number;
    };
    expect(body.playerId).toBe("did:privy:abc123");

    const iatSeconds = Math.floor(FIXED_NOW_MS / 1000);
    expect(body.exp).toBe(iatSeconds + 300);

    const verified = await verifyIdentity(body.token, SECRET, iatSeconds);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.payload.sub).toBe("did:privy:abc123");
      expect(verified.payload.aud).toBe("gom-lobby");
      expect(verified.payload.exp - verified.payload.iat).toBe(300);
    }
  });

  it("REGRESSION (review finding #2, BLOCKER): the identity token carries the verifier's resolved wallets in a separate `wallets` field, never folded into `sub`", async () => {
    const verifier = stubVerifier({
      userId: "did:privy:abc123",
      wallets: [
        "0xaaaa00000000000000000000000000000000aaaa",
        "0xbbbb00000000000000000000000000000000bbbb",
      ],
    });
    const req = makeRequest({ authorization: "Bearer privy-access-token" });

    const res = await handleIdentityRequest(req, {
      verifier,
      now: () => FIXED_NOW_MS,
    });
    const body = (await res.json()) as { token: string };
    const iatSeconds = Math.floor(FIXED_NOW_MS / 1000);
    const verified = await verifyIdentity(body.token, SECRET, iatSeconds);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.payload.sub).toBe("did:privy:abc123");
      expect(verified.payload.wallets).toEqual([
        "0xaaaa00000000000000000000000000000000aaaa",
        "0xbbbb00000000000000000000000000000000bbbb",
      ]);
    }
  });

  it("a guest identity always carries an empty wallets array", async () => {
    process.env.PVP_DEV_GUESTS = "true";
    const req = makeRequest({});

    const res = await handleIdentityRequest(req, {
      verifier: stubVerifier(null),
      now: () => FIXED_NOW_MS,
    });
    const body = (await res.json()) as { token: string };
    const iatSeconds = Math.floor(FIXED_NOW_MS / 1000);
    const verified = await verifyIdentity(body.token, SECRET, iatSeconds);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.payload.sub.startsWith("guest:")).toBe(true);
      expect(verified.payload.wallets).toEqual([]);
    }
  });

  // Residual 4 (LOW, fixed): before this fix, `deps.verifier.verify()`
  // throwing was completely unhandled — the promise this route returns
  // would reject instead of resolving to any `NextResponse` at all.
  // Now a `PrivyLookupFailedError` specifically maps to a distinct,
  // retryable 503, never a silent guest-shaped identity for a real,
  // token-verified holder.
  it("REGRESSION (residual 4): returns 503 IDENTITY_LOOKUP_FAILED when the Privy verifier's wallet lookup fails, never a silent guest downgrade", async () => {
    const verifier: PrivyVerifier = {
      verify: vi
        .fn()
        .mockRejectedValue(new PrivyLookupFailedError("did:privy:flaky")),
    };
    const req = makeRequest({ authorization: "Bearer privy-access-token" });

    const res = await handleIdentityRequest(req, {
      verifier,
      now: () => FIXED_NOW_MS,
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("IDENTITY_LOOKUP_FAILED");
  });

  it("returns 401 when the Privy verifier rejects the token", async () => {
    const verifier = stubVerifier(null);
    const req = makeRequest({ authorization: "Bearer garbage" });

    const res = await handleIdentityRequest(req, { verifier });

    expect(res.status).toBe(401);
  });

  it("returns 401 with no Authorization header and PVP dev guests off", async () => {
    process.env.PVP_DEV_GUESTS = "false";
    const verifier = stubVerifier(null);
    const req = makeRequest({});

    const res = await handleIdentityRequest(req, { verifier });

    expect(res.status).toBe(401);
    expect(res.cookies.get(GUEST_COOKIE_NAME)).toBeUndefined();
  });

  it("mints a dev guest identity with no Authorization header when PVP dev guests are on, and sets a guest cookie", async () => {
    process.env.PVP_DEV_GUESTS = "true";
    const verifier = stubVerifier(null);
    const req = makeRequest({});

    const res = await handleIdentityRequest(req, {
      verifier,
      now: () => FIXED_NOW_MS,
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { playerId: string; token: string };
    expect(body.playerId).toMatch(/^guest:/);
    const cookie = res.cookies.get(GUEST_COOKIE_NAME);
    expect(cookie).toBeDefined();
    expect(cookie?.value.length).toBeGreaterThan(0);
  });

  it("the SAME browser (same guest cookie presented back) keeps the SAME guest id across two calls", async () => {
    process.env.PVP_DEV_GUESTS = "true";
    const verifier = stubVerifier(null);

    const first = await handleIdentityRequest(makeRequest({}), {
      verifier,
      now: () => FIXED_NOW_MS,
    });
    const firstBody = (await first.json()) as { playerId: string };
    const issuedCookie = first.cookies.get(GUEST_COOKIE_NAME)!.value;

    const second = await handleIdentityRequest(
      makeRequest({ cookie: `${GUEST_COOKIE_NAME}=${issuedCookie}` }),
      { verifier, now: () => FIXED_NOW_MS + 5_000 },
    );
    const secondBody = (await second.json()) as { playerId: string };

    expect(secondBody.playerId).toBe(firstBody.playerId);
  });

  it("a tampered guest cookie is never trusted (mints a fresh guest id instead)", async () => {
    process.env.PVP_DEV_GUESTS = "true";
    const verifier = stubVerifier(null);

    const res = await handleIdentityRequest(
      makeRequest({ cookie: `${GUEST_COOKIE_NAME}=not-a-real-signed-value` }),
      { verifier, now: () => FIXED_NOW_MS },
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { playerId: string };
    expect(body.playerId).toMatch(/^guest:/);
  });

  it("rejects a bearer-token attempt once the per-IP rate limit is exhausted", async () => {
    const verifier = stubVerifier({ userId: "did:privy:rl" });
    let last = new Response();
    for (let i = 0; i < CAPACITY + 1; i++) {
      last = await handleIdentityRequest(
        makeRequest({ authorization: "Bearer x", ip: "198.51.100.9" }),
        { verifier, now: () => FIXED_NOW_MS },
      );
    }
    expect(last.status).toBe(429);
  });

  describe("finding 4: the guest-minting decision is server-only, never the public NEXT_PUBLIC_PVP_DEV flag", () => {
    it("the public NEXT_PUBLIC_PVP_DEV flag alone (no PVP_DEV_GUESTS) never enables guest minting", async () => {
      process.env.NEXT_PUBLIC_PVP_DEV = "true";
      delete process.env.PVP_DEV_GUESTS;
      const verifier = stubVerifier(null);

      const res = await handleIdentityRequest(makeRequest({}), { verifier });

      expect(res.status).toBe(401);
      expect(res.cookies.get(GUEST_COOKIE_NAME)).toBeUndefined();
    });

    it("PVP_DEV_GUESTS=true mints a guest identity regardless of NEXT_PUBLIC_PVP_DEV", async () => {
      process.env.PVP_DEV_GUESTS = "true";
      delete process.env.NEXT_PUBLIC_PVP_DEV;
      const verifier = stubVerifier(null);

      const res = await handleIdentityRequest(makeRequest({}), {
        verifier,
        now: () => FIXED_NOW_MS,
      });

      expect(res.status).toBe(200);
      const body = (await res.json()) as { playerId: string };
      expect(body.playerId).toMatch(/^guest:/);
    });

    it("PVP_DEV_GUESTS=false never enables guest minting even with the public flag on", async () => {
      process.env.PVP_DEV_GUESTS = "false";
      process.env.NEXT_PUBLIC_PVP_DEV = "true";
      const verifier = stubVerifier(null);

      const res = await handleIdentityRequest(makeRequest({}), { verifier });

      expect(res.status).toBe(401);
      expect(res.cookies.get(GUEST_COOKIE_NAME)).toBeUndefined();
    });
  });

  describe("finding 5: rate-limit key prefers a trusted platform IP header over caller-controlled X-Forwarded-For", () => {
    it("a caller-supplied X-Forwarded-For leftmost hop cannot be used to evade or collide with another caller's budget once a trusted header disagrees", async () => {
      const verifier = stubVerifier({ userId: "did:privy:trusted" });
      // Two different callers per X-Forwarded-For's (spoofable) leftmost
      // hop, but the SAME real client per the trusted platform header —
      // must share ONE budget, not two.
      let last = new Response();
      for (let i = 0; i < CAPACITY + 1; i++) {
        last = await handleIdentityRequest(
          makeRequest({
            authorization: "Bearer x",
            ip: `198.51.100.${i}`, // a different spoofed leftmost hop every time
            vercelForwardedFor: "203.0.113.99",
          }),
          { verifier, now: () => FIXED_NOW_MS },
        );
      }
      expect(last.status).toBe(429);
    });

    it("falls back to X-Forwarded-For's RIGHTMOST hop, not the leftmost, when no trusted header is present", async () => {
      const verifier = stubVerifier({ userId: "did:privy:xff" });
      // The leftmost hop is different on every call (caller-controlled);
      // the rightmost (closest, least spoofable) hop stays the same —
      // must still be treated as ONE caller sharing ONE budget.
      let last = new Response();
      for (let i = 0; i < CAPACITY + 1; i++) {
        last = await handleIdentityRequest(
          makeRequest({
            authorization: "Bearer x",
            forwardedForChain: `198.51.100.${i}, 203.0.113.50`,
          }),
          { verifier, now: () => FIXED_NOW_MS },
        );
      }
      expect(last.status).toBe(429);
    });
  });

  describe("finding 8: guest cookie server-side max-age check and Secure flag", () => {
    it("a signature-valid guest cookie older than the documented max age is rejected (mints a fresh guest instead)", async () => {
      process.env.PVP_DEV_GUESTS = "true";
      const first = await handleIdentityRequest(makeRequest({}), {
        verifier: stubVerifier(null),
        now: () => FIXED_NOW_MS,
      });
      const firstBody = (await first.json()) as { playerId: string };
      const issuedCookie = first.cookies.get(GUEST_COOKIE_NAME)!.value;

      // 31 days later — one day past the documented 30-day ceiling, even
      // though the signature itself is still perfectly valid.
      const second = await handleIdentityRequest(
        makeRequest({ cookie: `${GUEST_COOKIE_NAME}=${issuedCookie}` }),
        { verifier: stubVerifier(null), now: () => FIXED_NOW_MS + 31 * DAY_MS },
      );
      const secondBody = (await second.json()) as { playerId: string };

      expect(second.status).toBe(200);
      expect(secondBody.playerId).not.toBe(firstBody.playerId);
    });

    it("sets Secure on the guest cookie for a non-localhost (real deployment) request", async () => {
      process.env.PVP_DEV_GUESTS = "true";
      const res = await handleIdentityRequest(
        makeRequest({ url: "https://gameofmemes.example/api/lobby/identity" }),
        { verifier: stubVerifier(null), now: () => FIXED_NOW_MS },
      );

      const cookie = res.cookies.get(GUEST_COOKIE_NAME);
      expect(cookie?.secure).toBe(true);
    });

    it("does not set Secure for plain-http localhost (local dev with no TLS)", async () => {
      process.env.PVP_DEV_GUESTS = "true";
      const res = await handleIdentityRequest(
        makeRequest({ url: "http://localhost:3000/api/lobby/identity" }),
        { verifier: stubVerifier(null), now: () => FIXED_NOW_MS },
      );

      const cookie = res.cookies.get(GUEST_COOKIE_NAME);
      expect(cookie?.secure).toBeFalsy();
    });
  });

  describe("finding 9: a guest cookie payload can never verify as an identity token, and vice versa", () => {
    it("a minted identity token can never be resolved as a guest cookie's guestId", async () => {
      const verifier = stubVerifier({ userId: "did:privy:cross" });
      const res = await handleIdentityRequest(makeRequest({}), {
        verifier,
        now: () => FIXED_NOW_MS,
      });
      const { token } = (await res.json()) as { token: string };

      // Presenting the real identity token's own wire value AS IF it were
      // a signed guest cookie must never resolve to reusing its `sub` as
      // a guestId — it has no `guestId`/`typ: "guest-cookie"` claim, so
      // this must mint a brand new, unrelated guest id instead.
      const resolved = await resolveGuestId(token, SECRET, FIXED_NOW_MS);
      expect(resolved.isNew).toBe(true);
      expect(resolved.guestId).not.toBe("did:privy:cross");
    });

    it("a minted guest cookie can never verify as an identity token", async () => {
      process.env.PVP_DEV_GUESTS = "true";
      const res = await handleIdentityRequest(makeRequest({}), {
        verifier: stubVerifier(null),
        now: () => FIXED_NOW_MS,
      });
      const guestCookieValue = res.cookies.get(GUEST_COOKIE_NAME)!.value;

      const verified = await verifyIdentity(
        guestCookieValue,
        SECRET,
        Math.floor(FIXED_NOW_MS / 1000),
      );
      expect(verified.ok).toBe(false);
    });
  });
});
