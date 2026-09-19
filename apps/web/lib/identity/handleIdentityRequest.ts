/**
 * The testable core of `POST /api/lobby/identity`
 * (`app/api/lobby/identity/route.ts`) — split into its own module because
 * Next.js's App Router enforces that a `route.ts` file export ONLY
 * recognized route fields (`GET`/`POST`/`dynamic`/etc.); a second exported
 * function like this one fails `next build`'s route type-checking outright
 * ("is not a valid Route export field"). `route.ts` itself is now a thin
 * wrapper: real `PrivyVerifier` construction plus a call into
 * `handleIdentityRequest` below.
 *
 * See `route.ts`'s own doc comment for the full contract (two ways in:
 * real Privy bearer token or the dev-only guest cookie; response shape;
 * env var names; TTL; rate limiting) — this file just IMPLEMENTS it in a
 * way tests can call directly with a stubbed `PrivyVerifier` and a fixed
 * clock, per this stage's hard rule against exercising a real Privy login
 * in tests.
 */
import { NextRequest, NextResponse } from "next/server";
import { mintIdentity, type IdentityPayload } from "@gom/protocol";
import type { PrivyVerifier } from "./privyVerifier";
// Residual 4 (LOW, fixed): imported from the dependency-free
// `privyLookupError` module, NEVER from `./privyVerifier` as a value —
// that file imports `@privy-io/server-auth` at module scope, which
// actively refuses to load under this project's default `jsdom` test
// environment this route's own tests run in (see `route.test.ts`'s top
// comment and `./privyLookupError`'s own doc comment).
import { PrivyLookupFailedError } from "./privyLookupError";
import {
  GUEST_COOKIE_NAME,
  guestCookieOptions,
  resolveGuestId,
} from "./guestCookie";
import { checkRateLimit } from "./rateLimit";

/** `exp - iat` this route mints with — see `route.ts`'s top doc comment. */
const IDENTITY_TTL_SECONDS = 300;

export function getLobbyIdentitySecret(): string {
  const secret = process.env.LOBBY_IDENTITY_SECRET;
  if (!secret) {
    throw new Error(
      "LOBBY_IDENTITY_SECRET is required (must match apps/match's IDENTITY_HMAC_SECRET)",
    );
  }
  return secret;
}

/**
 * Finding 4: the dev-guest MINTING decision — never `NEXT_PUBLIC_PVP_DEV`
 * (a build-time PUBLIC flag baked straight into the client bundle, with
 * no relationship to which server environment is actually running it).
 * `matchServerConfig.ts::isPvpDevEnabled` still gates UI/route VISIBILITY
 * elsewhere (should the online lobby even show up) — a legitimate,
 * non-security-relevant use of a public flag; it must never ALSO be what
 * decides whether an unauthenticated caller gets a mintable identity.
 *
 * `PVP_DEV_GUESTS === "true"` — deliberately a DIFFERENT env var name than
 * the public flag, never `NEXT_PUBLIC_`-prefixed (see `credentials.md`'s
 * rule), so it can never leak into a client bundle. A real deployment
 * mints guest identities only if whoever configures that server's env
 * deliberately sets this — never as a side effect of a client-visible
 * build flag, which was the actual finding.
 *
 * `NODE_ENV !== "production"` was investigated as an ADDITIONAL,
 * independent gate and deliberately dropped: Next.js's own CLI
 * unconditionally sets `NODE_ENV` to `"production"` for EVERY `next
 * build`/`next start` invocation and to `"development"` for EVERY `next
 * dev` invocation — confirmed empirically (direct experiments bypassing
 * pnpm/npx entirely), contradicting what reading Next's source alone
 * suggested (a plain `process.env.NODE_ENV ||= defaultEnv`, which reads as
 * "only if unset" but is not the observed runtime behavior for reasons
 * not fully traced through Next's bundled internals). A caller-supplied
 * `NODE_ENV` is never honored either way — literally requiring `NODE_ENV
 * !== "production"` would make this path permanently unreachable under
 * ANY `next start`-served deployment, including this very project's own
 * required e2e gate (`apps/web/playwright.config.ts`), which needs it
 * reachable for two guest players with no real Privy login. `PVP_DEV_
 * GUESTS` alone is judged sufficient: it is exactly the kind of explicit,
 * auditable, server-only opt-in the finding asked for, and the residual
 * risk (whoever configures a real deployment's env must simply never set
 * it there) is the same trust boundary every other secret in this route
 * already relies on (e.g. `LOBBY_IDENTITY_SECRET`).
 */
function isDevGuestModeEnabled(): boolean {
  return process.env.PVP_DEV_GUESTS === "true";
}

/**
 * Best-effort caller IP for the rate limiter (finding 5). `X-Forwarded-
 * For`'s LEFTMOST hop is whatever the ORIGINAL caller claims for itself —
 * trivially spoofable (any caller can send `X-Forwarded-For: 1.2.3.4` and
 * pick its own rate-limit bucket, or worse, collide with someone else's)
 * — so it is never trusted as the primary signal.
 *
 * Prefers a header the deployment's own edge/proxy layer sets and a
 * client can never inject: `X-Vercel-Forwarded-For` (Vercel's edge
 * network overwrites this on every request) or the more generic
 * `X-Real-IP` a trusted reverse proxy sets. This assumes the deployment
 * actually sits behind that kind of trusted layer — documented here
 * rather than silently assumed: running this route directly exposed to
 * the internet with neither header set falls all the way through to the
 * `X-Forwarded-For` fallback below, which is only as trustworthy as
 * whatever DOES sit in front of it.
 *
 * Failing that, falls back to `X-Forwarded-For`'s RIGHTMOST hop, never
 * the leftmost: by convention each proxy in the chain APPENDS the
 * address it saw the request arrive from, so the rightmost entry is the
 * hop closest to THIS server — the one a caller earlier in the chain
 * cannot rewrite after the fact (assuming at least one real proxy sits
 * in the path; with none at all, the whole header is caller-supplied
 * regardless of which end is read).
 */
/**
 * Exported (stage 2b) so `/api/collection`'s handler can reuse the exact
 * same best-effort-IP resolution for its own per-IP rate limit, instead
 * of a second, subtly-different implementation of the same trust
 * reasoning documented above.
 */
export function clientIp(req: NextRequest): string {
  const trusted =
    req.headers.get("x-vercel-forwarded-for") ?? req.headers.get("x-real-ip");
  if (trusted) {
    const first = trusted.split(",")[0]?.trim();
    if (first) return first;
  }
  const forwardedFor = req.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const hops = forwardedFor
      .split(",")
      .map((hop) => hop.trim())
      .filter((hop) => hop.length > 0);
    const closest = hops.at(-1);
    if (closest) return closest;
  }
  return "unknown";
}

export interface IdentityRouteDeps {
  verifier: PrivyVerifier;
  /** Injectable clock — tests pass a fixed value so `iat`/`exp` are
   * deterministic instead of racing `Date.now()`. */
  now?: () => number;
}

export async function handleIdentityRequest(
  req: NextRequest,
  deps: IdentityRouteDeps,
): Promise<NextResponse> {
  const now = deps.now ?? (() => Date.now());

  if (!checkRateLimit(`identity:${clientIp(req)}`, now())) {
    return NextResponse.json({ error: "rate limited" }, { status: 429 });
  }

  const authHeader = req.headers.get("authorization");
  const bearerMatch = authHeader?.match(/^Bearer\s+(.+)$/i);
  const privyToken = bearerMatch?.[1]?.trim();

  let playerId: string;
  let wallets: string[] = [];
  let guestCookieValue: string | null = null;

  if (privyToken) {
    let verified: Awaited<ReturnType<PrivyVerifier["verify"]>>;
    try {
      verified = await deps.verifier.verify(privyToken);
    } catch (err) {
      // Residual 4 (LOW, fixed): `resolveVerifiedCaller` now throws
      // `PrivyLookupFailedError` (rather than degrading to `wallets: []`)
      // when the Privy token itself verified fine but resolving its
      // linked wallets failed — a real holder must see a distinct,
      // retryable 503, never be silently minted a guest-shaped identity
      // (see that error class's doc comment for the full story). Any
      // OTHER thrown error is a genuine bug in the verifier and is left
      // to propagate/500, same as before this fix.
      if (err instanceof PrivyLookupFailedError) {
        return NextResponse.json(
          { error: "IDENTITY_LOOKUP_FAILED" },
          { status: 503 },
        );
      }
      throw err;
    }
    if (!verified) {
      return NextResponse.json(
        { error: "invalid or expired Privy token" },
        { status: 401 },
      );
    }
    playerId = verified.userId;
    // Review finding #2 (BLOCKER): `wallets` is the ONLY field that
    // carries ownership-capable addresses — `playerId`/`sub` stays the
    // Privy DID, never a wallet, so it can never be mistaken for one
    // downstream (see `@gom/protocol`'s `IdentityPayloadSchema` doc
    // comment for the full story this fixes).
    wallets = verified.wallets;
  } else if (isDevGuestModeEnabled()) {
    const existing = req.cookies.get(GUEST_COOKIE_NAME)?.value;
    const resolved = await resolveGuestId(
      existing,
      getLobbyIdentitySecret(),
      now(),
    );
    playerId = resolved.guestId;
    guestCookieValue = resolved.cookieValue;
    // A guest has no linked wallet by construction and therefore can
    // never own an NFT — `apps/match`'s `resolvePendingCards` rejects a
    // guest's pending-card claim outright (`GUEST_CANNOT_USE_PENDING`)
    // based on this being empty, never by inspecting `sub`.
    wallets = [];
  } else {
    return NextResponse.json(
      { error: "missing Authorization: Bearer <privy token>" },
      { status: 401 },
    );
  }

  const iat = Math.floor(now() / 1000);
  const exp = iat + IDENTITY_TTL_SECONDS;
  const payload: IdentityPayload = {
    sub: playerId,
    wallets,
    iat,
    exp,
    aud: "gom-lobby",
    typ: "identity",
  };
  const token = await mintIdentity(payload, getLobbyIdentitySecret());

  const response = NextResponse.json({ token, playerId, exp });
  if (guestCookieValue) {
    response.cookies.set(
      GUEST_COOKIE_NAME,
      guestCookieValue,
      guestCookieOptions(req),
    );
  }
  return response;
}
