import { describe, expect, it } from "vitest";
import {
  TICKET_MAX_TTL_SECONDS,
  mintTicket,
  verifyTicket,
  type TicketPayload,
} from "../src/auth/ticket";

const SECRET = "test-secret-do-not-use-in-prod";
const AUD = "gom-match" as const;

/** Mirrors `webCrypto.ts`'s own base64url encoder (used directly here, not
 * re-imported, because this test needs to forge a re-encoded payload
 * exactly as an attacker crafting a tampered token would — without relying
 * on the module it's testing). */
function base64UrlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// Residual 3: `exp - iat` must fit under `TICKET_MAX_TTL_SECONDS` (120s)
// — the default fixture (`iat: 900, exp: 1020`, a 120s TTL) sits exactly
// at that ceiling, checked at `nowSeconds: 1000` (between `iat` and
// `exp`) throughout this file's existing tests (which previously used
// `exp: 2_000` with no `iat` at all — both updated now that `iat` is a
// required field).
function ticketPayload(overrides: Partial<TicketPayload> = {}): TicketPayload {
  return {
    matchId: "m1",
    playerId: "p1",
    jti: "jti-1",
    iat: 900,
    exp: 1_020,
    aud: AUD,
    ...overrides,
  };
}

describe("mintTicket / verifyTicket", () => {
  it("mints a ticket that verifies successfully before expiry", async () => {
    const payload = ticketPayload();
    const token = await mintTicket(payload, SECRET);
    const result = await verifyTicket(token, SECRET, 1_000);
    expect(result).toEqual({ ok: true, payload });
  });

  it("rejects a ticket at/after its exp", async () => {
    const payload = ticketPayload({ exp: 1_000 });
    const token = await mintTicket(payload, SECRET);
    expect(await verifyTicket(token, SECRET, 1_000)).toEqual({
      ok: false,
      reason: "EXPIRED",
    });
    expect(await verifyTicket(token, SECRET, 1_001)).toEqual({
      ok: false,
      reason: "EXPIRED",
    });
  });

  it("rejects a ticket signed with a different secret", async () => {
    const payload = ticketPayload();
    const token = await mintTicket(payload, SECRET);
    const result = await verifyTicket(
      token,
      "a-completely-different-secret",
      1_000,
    );
    expect(result).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });

  it("rejects a tampered payload (signature no longer matches)", async () => {
    const payload = ticketPayload();
    const token = await mintTicket(payload, SECRET);
    const [payloadB64, signatureB64] = token.split(".");

    // Tamper with the payload by swapping in a different player's claim,
    // re-encoded the same way `mintTicket` would, but WITHOUT re-signing —
    // this is exactly what an attacker with no knowledge of `SECRET` can
    // produce.
    const tamperedPayload = { ...payload, playerId: "p2" };
    const tamperedPayloadB64 = base64UrlEncode(JSON.stringify(tamperedPayload));
    const tampered = `${tamperedPayloadB64}.${signatureB64}`;

    expect(await verifyTicket(tampered, SECRET, 1_000)).toEqual({
      ok: false,
      reason: "BAD_SIGNATURE",
    });
    // Sanity: the untampered token still round-trips with the fixed
    // `payloadB64` it started with.
    expect(payloadB64.length).toBeGreaterThan(0);
  });

  it("rejects a malformed token (wrong number of parts)", async () => {
    expect(await verifyTicket("not-a-real-token", SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
    });
    expect(await verifyTicket("a.b.c", SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
    });
    expect(await verifyTicket("", SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
    });
  });

  it("rejects a token whose signature part isn't valid base64url", async () => {
    expect(await verifyTicket("abc.not*base64url!!", SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
    });
  });

  // Finding 1: domain separation. A well-signed payload with any `aud`
  // other than "gom-match" (e.g. an identity token's own "gom-lobby", or
  // one simply missing) must never verify as a ticket — this is what
  // stops a leaked identity token from being replayed as a match ticket.
  it('rejects a well-signed payload whose aud isn\'t "gom-match"', async () => {
    const wrongAud = { ...ticketPayload(), aud: "gom-lobby" };
    const token = await mintTicket(
      wrongAud as unknown as TicketPayload,
      SECRET,
    );
    expect(await verifyTicket(token, SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
    });
  });

  it("rejects a well-signed payload with no aud at all", async () => {
    const { aud: _aud, ...withoutAud } = ticketPayload();
    const token = await mintTicket(
      withoutAud as unknown as TicketPayload,
      SECRET,
    );
    expect(await verifyTicket(token, SECRET, 1_000)).toEqual({
      ok: false,
      reason: "MALFORMED",
    });
  });

  // Residual 3: same TTL discipline as `identity.ts::verifyIdentity` — see
  // that file's matching tests. All of these currently pass on unpatched
  // `verifyTicket`, which only ever checked `exp <= nowSeconds`.
  describe("residual 3: iat/TTL discipline", () => {
    it("rejects an iat claimed far in the future", async () => {
      const payload = ticketPayload({ iat: 100_000, exp: 100_050 });
      const token = await mintTicket(payload, SECRET);
      expect(await verifyTicket(token, SECRET, 1_000)).toEqual({
        ok: false,
        reason: "IAT_INVALID",
      });
    });

    it("rejects a ticket whose exp - iat exceeds the max TTL", async () => {
      const payload = ticketPayload({
        iat: 900,
        exp: 900 + TICKET_MAX_TTL_SECONDS + 1,
      });
      const token = await mintTicket(payload, SECRET);
      expect(await verifyTicket(token, SECRET, 900)).toEqual({
        ok: false,
        reason: "TTL_EXCEEDED",
      });
    });

    it("accepts a ticket exactly at the max TTL boundary", async () => {
      const payload = ticketPayload({
        iat: 900,
        exp: 900 + TICKET_MAX_TTL_SECONDS,
      });
      const token = await mintTicket(payload, SECRET);
      expect(await verifyTicket(token, SECRET, 900)).toEqual({
        ok: true,
        payload,
      });
    });

    it("respects a caller-supplied maxTtlSeconds override", async () => {
      const payload = ticketPayload({ iat: 900, exp: 900 + 60 });
      const token = await mintTicket(payload, SECRET);
      // 60s TTL is under the default 120s ceiling, but exceeds a
      // caller-supplied 30s override.
      expect(await verifyTicket(token, SECRET, 900, 30)).toEqual({
        ok: false,
        reason: "TTL_EXCEEDED",
      });
    });
  });
});
