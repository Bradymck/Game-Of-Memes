/**
 * Wraps `@privy-io/server-auth`'s `PrivyClient.verifyAuthToken` behind a
 * tiny interface so `app/api/lobby/identity/route.ts` (and its tests)
 * depend on `PrivyVerifier`, never the concrete SDK client directly — per
 * this stage's own hard rule ("the Privy-verified path is unit-tested
 * with a stubbed verifier, never with a real login"), a test constructs a
 * `PrivyVerifier` by hand (no network, no real Privy app) instead of
 * mocking module internals.
 *
 * Returns the verified caller's Privy `userId` (their Privy DID, e.g.
 * `did:privy:clxxxx...`) — NOT a wallet address. `verifyAuthToken` alone
 * only ever proves "this token was issued by Privy for user X"; resolving
 * X's linked wallet address would need a SEPARATE `client.getUser(...)`
 * call, which Privy's own docs flag as strictly rate-limited and which
 * would also fail for a real, legitimately-authenticated Privy user who
 * has no linked wallet at all (email/social login only). Since this
 * stage's identity token only needs a stable, unique `sub` — not
 * specifically a wallet address — `route.ts` documents (and this file
 * enforces) the choice: `playerId = the verified Privy userId`.
 */
import { PrivyClient } from "@privy-io/server-auth";

export interface VerifiedPrivyCaller {
  /** The verified caller's Privy user id (DID) — see this file's doc
   * comment for why this, not a wallet address, is what `route.ts` uses
   * as `playerId`. */
  userId: string;
}

export interface PrivyVerifier {
  /** Verifies a Privy access/identity token. Returns `null` (never
   * throws) for anything invalid/expired/malformed — `route.ts` maps
   * `null` straight to a 401, exactly like an absent header. */
  verify(token: string): Promise<VerifiedPrivyCaller | null>;
}

export function createPrivyVerifier(
  appId: string,
  appSecret: string,
): PrivyVerifier {
  const client = new PrivyClient(appId, appSecret);
  return {
    async verify(token: string): Promise<VerifiedPrivyCaller | null> {
      try {
        const claims = await client.verifyAuthToken(token);
        if (!claims.userId) return null;
        return { userId: claims.userId };
      } catch {
        // Expired/malformed/wrong-app token, or a transient Privy API
        // error — all treated identically as "not verified" here;
        // `route.ts` doesn't distinguish reasons in its 401 response
        // (never echoing raw SDK error text to the client — see
        // LESSONS.md's "never publish raw error text" rule).
        return null;
      }
    },
  };
}
