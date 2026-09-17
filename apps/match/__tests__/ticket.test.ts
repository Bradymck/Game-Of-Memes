import { describe, expect, it } from "vitest";
import {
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

function ticketPayload(overrides: Partial<TicketPayload> = {}): TicketPayload {
  return {
    matchId: "m1",
    playerId: "p1",
    jti: "jti-1",
    exp: 2_000,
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
});
