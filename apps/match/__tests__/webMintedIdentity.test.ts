import { mintIdentity } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import { authHeader, callWorker, jsonBody, testEnv } from "./helpers";

/**
 * Stage 4b1 moved `mintIdentity`/`verifyIdentity` into `@gom/protocol` so
 * `apps/web/app/api/lobby/identity/route.ts` (the ONLY place stage 4b's
 * Next.js side may mint one — see `apps/match/README.md`) and this
 * Worker's own verify path import the exact same implementation instead
 * of two hand-synced copies. This test calls `mintIdentity` directly, the
 * same way that route does, WITHOUT going through this test suite's own
 * `helpers.ts::mintIdentityToken` convenience wrapper (which every other
 * test in this suite already exercises this same function through, many
 * times over) — an explicit, dedicated regression net proving "a token
 * minted the way stage 4b's web route mints one is accepted by this real
 * Worker", not just "the two functions happen to have compatible types".
 */
describe("cross-package: a web-minted identity token verifies against the real Worker", () => {
  it("POST /lobby succeeds with a token minted directly via @gom/protocol's mintIdentity", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await mintIdentity(
      {
        sub: "web-minted-player",
        wallets: [],
        iat: now,
        exp: now + 300,
        aud: "gom-lobby",
        typ: "identity",
      },
      testEnv.IDENTITY_HMAC_SECRET,
    );

    const response = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(token),
    });

    expect(response.status).toBe(201);
    const body = await jsonBody<{ roomCode: string; lobbyId: string }>(
      response,
    );
    expect(body.roomCode).toHaveLength(6);
  });

  it("rejects a token minted with the WRONG secret (proves this is a real signature check, not a shape check)", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await mintIdentity(
      {
        sub: "web-minted-player",
        wallets: [],
        iat: now,
        exp: now + 300,
        aud: "gom-lobby",
        typ: "identity",
      },
      "not-the-workers-identity-secret",
    );

    const response = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(token),
    });

    expect(response.status).toBe(401);
  });

  it("rejects a token minted with aud: 'gom-match' (a ticket-shaped claim, not identity)", async () => {
    const now = Math.floor(Date.now() / 1000);
    // Deliberately cast past the literal-type guard: this simulates a
    // caller handing a differently-audienced token to the identity
    // verifier, which `verifyIdentity`'s runtime `aud` check must still
    // catch even though TypeScript itself would refuse this call site in
    // real (non-test) code.
    const token = await mintIdentity(
      {
        sub: "web-minted-player",
        wallets: [],
        iat: now,
        exp: now + 300,
        aud: "gom-match" as unknown as "gom-lobby",
        typ: "identity",
      },
      testEnv.IDENTITY_HMAC_SECRET,
    );

    const response = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(token),
    });

    expect(response.status).toBe(401);
  });
});
