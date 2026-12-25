/**
 * Stage 4b1: the ONLY place that may mint a `@gom/match` identity token
 * (see `apps/match/README.md`'s "Identity token contract for stage 4b" —
 * `apps/match` itself never mints one, only verifies). Two ways to reach
 * it:
 *
 * 1. A real, logged-in Privy caller: `Authorization: Bearer <privy access
 *    token>` (from the client's `getAccessToken()`). Verified server-side
 *    via `PrivyVerifier` (`lib/identity/privyVerifier.ts`) before anything
 *    is minted — an identity token is never mintable for an
 *    unauthenticated caller. `playerId = the verified Privy userId` (their
 *    Privy DID, e.g. `did:privy:clxxxx...`) — a stable, unique subject
 *    id, NEVER a wallet address (a DID can't be compared against an
 *    on-chain `ownerOf` result). REVIEW FINDING #2 (BLOCKER, fixed):
 *    `PrivyVerifier.verify()` ALSO resolves the caller's linked wallet
 *    addresses (`client.getUser` -> `linkedAccounts` of type `wallet`,
 *    embedded and external) and this route puts them in the identity
 *    token's SEPARATE `wallets` field (`[]` for a wallet-less
 *    email/social-only login — not an error). `apps/match`'s
 *    `resolvePendingCards` checks a pending card's on-chain owner against
 *    `wallets`, never `sub` — see `privyVerifier.ts`'s and
 *    `@gom/protocol`'s `IdentityPayloadSchema` doc comments for the full
 *    story of the bug this replaced (comparing a DID to a wallet address
 *    could never pass, for any real player).
 *
 * 2. Dev-only guest mode: `PVP_DEV_GUESTS === "true"` (server-only — see
 *    finding 4 below) AND no `Authorization` header presented -> mints a
 *    `guest:<uuid>` identity
 *    bound to a signed, HttpOnly cookie (`lib/identity/guestCookie.ts`) so
 *    the same browser keeps the same guest id across requests, without
 *    ever trusting a client-chosen id. `NEXT_PUBLIC_PVP_DEV` (a build-time
 *    PUBLIC flag) never gates this — it only controls whether the online
 *    lobby UI itself is shown (`app/page.tsx`, `matchServerConfig.ts::
 *    isPvpDevEnabled`); a public, client-bundle-visible flag deciding
 *    whether an unauthenticated caller can mint a real identity was
 *    finding 4 (a build ever shipped with it "on" — even by accident —
 *    would let anyone mint a guest identity, entirely independent of
 *    which server environment was actually running it). See
 *    `lib/identity/handleIdentityRequest.ts::isDevGuestModeEnabled`'s doc
 *    comment for the full reasoning.
 *
 * Response: `{token, playerId, exp}` — `token` is the signed identity
 * token (`Authorization: Bearer <token>` on every lobby HTTP call,
 * `identity.<token>` in `Sec-WebSocket-Protocol` for the match WebSocket;
 * see `lib/lobbyApi.ts`/`lib/gameClient.ts`). `exp` (unix seconds) lets a
 * caller schedule its own refresh before expiry — there is no refresh
 * endpoint; re-POSTing here is the only way to get a new token.
 *
 * Env vars (names only — real values live in Keychain/deployment config,
 * never this repo; see `credentials.md`):
 *   - `PRIVY_APP_ID` / `PRIVY_APP_SECRET` — server-side Privy app
 *     credentials for `PrivyClient` (NOT the `NEXT_PUBLIC_PRIVY_APP_ID`
 *     the client already uses for login — that one is public by design;
 *     these two are not).
 *   - `LOBBY_IDENTITY_SECRET` — server-only HMAC secret. Must be the EXACT
 *     same value `apps/match`'s Worker is configured with as
 *     `IDENTITY_HMAC_SECRET` (shared out-of-band, e.g. both read from the
 *     same Keychain entry at deploy time) — a token minted with a
 *     different secret fails `verifyIdentity` outright.
 *   - `PVP_DEV_GUESTS` — server-only. The ONLY thing that gates the dev
 *     guest MINTING path (see above). Never `NEXT_PUBLIC_`-prefixed —
 *     must not be visible to a client bundle. (`NODE_ENV !== "production"`
 *     was investigated as an additional gate and dropped — see `lib/
 *     identity/handleIdentityRequest.ts::isDevGuestModeEnabled`'s doc
 *     comment for why it's structurally unusable here.)
 *   - `NEXT_PUBLIC_PVP_DEV` — gates the online lobby UI's VISIBILITY only
 *     (`app/page.tsx`'s "Play online (dev)" section) — never the guest
 *     minting decision above.
 *
 * TTL: mints `exp - iat = 300` seconds (5 minutes) — comfortably under
 * `@gom/protocol`'s `IDENTITY_MAX_TTL_SECONDS` (600s) hard ceiling, not
 * against it; see that constant's own doc comment for why "well under,
 * not at, the ceiling" matters.
 *
 * Rate limiting: a simple per-IP in-memory bucket (`lib/identity/
 * rateLimit.ts`) — a documented limitation (not the durable, shared limit
 * `apps/match`'s own `RateLimiter` DO provides), sufficient for this
 * stage's dev-flagged, low-traffic route.
 *
 * This file is deliberately a thin wrapper: the actual logic (and every
 * test) lives in `lib/identity/handleIdentityRequest.ts` — Next.js's App
 * Router only allows a `route.ts` to export recognized route fields
 * (`GET`/`POST`/`dynamic`/etc.), so the testable core can't live here
 * directly without failing `next build`'s route type-checking.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  handleIdentityRequest,
  type IdentityRouteDeps,
} from "@/lib/identity/handleIdentityRequest";
import {
  createPrivyVerifier,
  type PrivyVerifier,
} from "@/lib/identity/privyVerifier";
import { createMemoizedPrivyVerifierFactory } from "@/lib/identity/memoizedPrivyVerifier";

export const dynamic = "force-dynamic";

/** Finding 13: see `memoizedPrivyVerifier.ts`'s doc comment — the
 * underlying real `PrivyClient` is only ever (re)built when the
 * `(appId, appSecret)` pair actually changes, not on every `verify()`
 * call. Lazy (never at module load time) so importing this route doesn't
 * require `PRIVY_APP_ID`/`PRIVY_APP_SECRET` to already be set (e.g. a
 * dev-guest-only environment that never configured real Privy
 * credentials at all) — a misconfigured deployment gets a 401 on a real
 * Privy-token attempt, not a crashed route. */
const memoizedCreatePrivyVerifier =
  createMemoizedPrivyVerifierFactory(createPrivyVerifier);

function getRealVerifier(): PrivyVerifier {
  return {
    async verify(token) {
      const appId = process.env.PRIVY_APP_ID;
      const appSecret = process.env.PRIVY_APP_SECRET;
      if (!appId || !appSecret) return null;
      return memoizedCreatePrivyVerifier(appId, appSecret).verify(token);
    },
  };
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const deps: IdentityRouteDeps = { verifier: getRealVerifier() };
  return handleIdentityRequest(req, deps);
}
