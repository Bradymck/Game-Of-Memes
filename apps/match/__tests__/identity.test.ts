import { describe, expect, it } from "vitest";
import {
  extractBearerToken,
  mintIdentity,
  verifyIdentity,
  verifyIdentityFromRequest,
  type IdentityPayload,
} from "../src/auth/identity";

const SECRET = "test-secret-do-not-use-in-prod";
const AUD = "gom-lobby" as const;

function identityPayload(
  overrides: Partial<IdentityPayload> = {},
): IdentityPayload {
  return { sub: "0xabc", iat: 500, exp: 2_000, aud: AUD, ...overrides };
}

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

  it("rejects an empty sub", async () => {
    const token = await mintIdentity(identityPayload({ sub: "" }), SECRET);
    expect(await verifyIdentity(token, SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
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
      identityPayload({ sub: "p1", iat: now, exp: now + 300 }),
      SECRET,
    );
    const req = new Request("http://test/x", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(await verifyIdentityFromRequest(req, SECRET)).toEqual({
      ok: true,
      playerId: "p1",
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
