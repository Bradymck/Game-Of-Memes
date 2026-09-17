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
import { isPvpDevEnabled } from "@/lib/matchServerConfig";
import type { PrivyVerifier } from "./privyVerifier";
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

/** Best-effort caller IP for the rate limiter — trusts `X-Forwarded-For`/
 * `X-Real-IP` (set by Vercel's edge/proxy layer in real deployments);
 * falls back to a fixed key (shared budget for every direct/local caller)
 * rather than disabling the limiter outright when neither header is
 * present. */
function clientIp(req: NextRequest): string {
  const forwardedFor = req.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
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
  let guestCookieValue: string | null = null;

  if (privyToken) {
    const verified = await deps.verifier.verify(privyToken);
    if (!verified) {
      return NextResponse.json(
        { error: "invalid or expired Privy token" },
        { status: 401 },
      );
    }
    playerId = verified.userId;
  } else if (isPvpDevEnabled()) {
    const existing = req.cookies.get(GUEST_COOKIE_NAME)?.value;
    const resolved = await resolveGuestId(existing, getLobbyIdentitySecret());
    playerId = resolved.guestId;
    guestCookieValue = resolved.cookieValue;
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
    iat,
    exp,
    aud: "gom-lobby",
  };
  const token = await mintIdentity(payload, getLobbyIdentitySecret());

  const response = NextResponse.json({ token, playerId, exp });
  if (guestCookieValue) {
    response.cookies.set(
      GUEST_COOKIE_NAME,
      guestCookieValue,
      guestCookieOptions,
    );
  }
  return response;
}
