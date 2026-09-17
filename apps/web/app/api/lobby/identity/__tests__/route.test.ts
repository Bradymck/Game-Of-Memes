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
import { resetRateLimitStateForTests } from "@/lib/identity/rateLimit";
import { GUEST_COOKIE_NAME } from "@/lib/identity/guestCookie";

const SECRET = "test-only-lobby-identity-secret";

function stubVerifier(result: { userId: string } | null): PrivyVerifier {
  return { verify: vi.fn().mockResolvedValue(result) };
}

function makeRequest(
  opts: {
    authorization?: string;
    cookie?: string;
    ip?: string;
  } = {},
): NextRequest {
  const headers = new Headers();
  if (opts.authorization) headers.set("authorization", opts.authorization);
  if (opts.cookie) headers.set("cookie", opts.cookie);
  headers.set("x-forwarded-for", opts.ip ?? "203.0.113.5");
  return new NextRequest("http://localhost/api/lobby/identity", {
    method: "POST",
    headers,
  });
}

/** This test's own fixed clock — every case passes `now` explicitly so
 * `iat`/`exp` assertions never race the real wall clock. */
const FIXED_NOW_MS = 1_700_000_000_000;

describe("POST /api/lobby/identity", () => {
  const originalSecret = process.env.LOBBY_IDENTITY_SECRET;
  const originalDevFlag = process.env.NEXT_PUBLIC_PVP_DEV;

  beforeEach(() => {
    process.env.LOBBY_IDENTITY_SECRET = SECRET;
    resetRateLimitStateForTests();
  });

  afterEach(() => {
    process.env.LOBBY_IDENTITY_SECRET = originalSecret;
    process.env.NEXT_PUBLIC_PVP_DEV = originalDevFlag;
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

  it("returns 401 when the Privy verifier rejects the token", async () => {
    const verifier = stubVerifier(null);
    const req = makeRequest({ authorization: "Bearer garbage" });

    const res = await handleIdentityRequest(req, { verifier });

    expect(res.status).toBe(401);
  });

  it("returns 401 with no Authorization header and PVP dev mode off", async () => {
    process.env.NEXT_PUBLIC_PVP_DEV = "false";
    const verifier = stubVerifier(null);
    const req = makeRequest({});

    const res = await handleIdentityRequest(req, { verifier });

    expect(res.status).toBe(401);
    expect(res.cookies.get(GUEST_COOKIE_NAME)).toBeUndefined();
  });

  it("mints a dev guest identity with no Authorization header when PVP dev mode is on, and sets a guest cookie", async () => {
    process.env.NEXT_PUBLIC_PVP_DEV = "true";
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
    process.env.NEXT_PUBLIC_PVP_DEV = "true";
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
    process.env.NEXT_PUBLIC_PVP_DEV = "true";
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
    for (let i = 0; i < 11; i++) {
      last = await handleIdentityRequest(
        makeRequest({ authorization: "Bearer x", ip: "198.51.100.9" }),
        { verifier, now: () => FIXED_NOW_MS },
      );
    }
    expect(last.status).toBe(429);
  });
});
