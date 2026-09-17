/**
 * Stage 4b1's dev-only guest identity: `NEXT_PUBLIC_PVP_DEV === "true"`
 * lets a caller with no Privy login mint an identity token anyway, bound
 * to a `guest:<uuid>` id — but per `apps/match/README.md`'s minting
 * contract ("never accept a client-chosen id"), the ROUTE must be the one
 * deciding that id, never a value the browser sends. This file is what
 * makes "the same browser keeps the same guest id" possible without that:
 * the guest id lives inside an HttpOnly cookie whose VALUE is signed with
 * `LOBBY_IDENTITY_SECRET` (via `@gom/protocol`'s `signPayload`/
 * `verifySignedPayload` — the same primitives `mintIdentity`/
 * `verifyIdentity` use, reused here rather than reinvented), so a caller
 * can present the cookie back but can never forge or edit one — a raw
 * `Cookie: gom_pvp_guest=whatever-i-want` header fails signature
 * verification and is treated exactly like "no cookie yet" (mint a fresh
 * guest id instead of trusting the tampered one).
 */
import type { NextRequest } from "next/server";
import { signPayload, verifySignedPayload } from "@gom/protocol";

export const GUEST_COOKIE_NAME = "gom_pvp_guest";

/** Matches `LOBBY_IDENTITY_SECRET`'s own TTL discipline (see `route.ts`) —
 * the cookie is re-signed with a fresh expiry on every dev-guest request,
 * so a returning guest's cookie never actually goes stale in practice;
 * this is just the ceiling on how long a single signed value is honored
 * if the browser is closed and reopened without ever hitting the route
 * again in between.
 *
 * Finding 8: previously enforced ONLY by the cookie's own `maxAge` below —
 * a purely client-side, browser-enforced expiry the SERVER never
 * independently checked. `resolveGuestId` now also verifies a presented
 * cookie's own signed `iat` against this same ceiling, so a value that
 * somehow outlives the browser's own expiry (a restored profile backup, a
 * manually replayed old value) is rejected server-side too, not trusted
 * forever just because the signature still checks out. */
const GUEST_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days

/** Finding 9: an explicit domain tag distinct from `auth/identity.ts`'s
 * `IDENTITY_TYP` — this payload is signed with the SAME
 * `LOBBY_IDENTITY_SECRET` as a real identity token (see this file's top
 * doc comment), so `isGuestCookiePayload`/`isIdentityPayload` each check
 * `typ` explicitly rather than relying on the two shapes happening to
 * differ (`sub`/`exp`/`aud` vs. `guestId`) as the only thing keeping them
 * apart. */
const GUEST_COOKIE_TYP = "guest-cookie" as const;

interface GuestCookiePayload {
  guestId: string;
  iat: number;
  typ: typeof GUEST_COOKIE_TYP;
}

function isGuestCookiePayload(value: unknown): value is GuestCookiePayload {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.guestId === "string" &&
    v.guestId.startsWith("guest:") &&
    typeof v.iat === "number" &&
    v.typ === GUEST_COOKIE_TYP
  );
}

export interface ResolvedGuest {
  guestId: string;
  /** The signed cookie value to (re-)set on the response — callers should
   * always set it, even when `isNew` is false, so a returning guest's
   * cookie expiry keeps sliding forward. */
  cookieValue: string;
  isNew: boolean;
}

/**
 * Verifies `existingCookieValue` (if present) against `secret` and reuses
 * its `guestId` when valid AND not older than `GUEST_COOKIE_MAX_AGE_
 * SECONDS` (finding 8); mints a fresh, random `guest:<uuid>` and signs it
 * otherwise (missing cookie, tampered value, a signature made with a
 * since-rotated secret, a wrong `typ`, or one simply too old). Never
 * throws — every rejection reason is treated as "no cookie yet", the same
 * as a first-ever visit. `now` is injectable for deterministic tests —
 * never reads `Date.now()` more than once per call.
 */
export async function resolveGuestId(
  existingCookieValue: string | undefined,
  secret: string,
  now: number = Date.now(),
): Promise<ResolvedGuest> {
  const nowSeconds = Math.floor(now / 1000);

  if (existingCookieValue) {
    const verified = await verifySignedPayload(existingCookieValue, secret);
    if (verified.ok) {
      try {
        const parsed: unknown = JSON.parse(verified.payloadJson);
        const ageSeconds = isGuestCookiePayload(parsed)
          ? nowSeconds - parsed.iat
          : null;
        if (
          isGuestCookiePayload(parsed) &&
          ageSeconds !== null &&
          ageSeconds >= 0 &&
          ageSeconds <= GUEST_COOKIE_MAX_AGE_SECONDS
        ) {
          // Re-sign with a fresh `iat` so the cookie's effective expiry
          // slides forward on every visit, but the `guestId` itself never
          // changes for as long as the browser keeps presenting it.
          const cookieValue = await signPayload(
            {
              guestId: parsed.guestId,
              iat: nowSeconds,
              typ: GUEST_COOKIE_TYP,
            },
            secret,
          );
          return { guestId: parsed.guestId, cookieValue, isNew: false };
        }
        // Finding 8: either the shape/typ didn't match, or it did but the
        // claimed `iat` is too old (or, symmetrically, claims to be in
        // the future — never legitimate either) — fall through to
        // minting a fresh guest exactly like a missing/tampered cookie.
      } catch {
        // Malformed JSON payload — fall through to minting a new guest.
      }
    }
  }

  const guestId = `guest:${crypto.randomUUID()}`;
  const cookieValue = await signPayload(
    { guestId, iat: nowSeconds, typ: GUEST_COOKIE_TYP },
    secret,
  );
  return { guestId, cookieValue, isNew: true };
}

/** Finding 8: `Secure` unless this request is plain, unencrypted HTTP to
 * localhost (local dev with no TLS terminator in front of it) — a cookie
 * without `Secure` can be sent over an unencrypted connection an attacker
 * on the same network can read. Real deployments (always HTTPS) always
 * get `secure: true`; `next dev`'s default `http://localhost:3000` still
 * works without needing a local TLS cert. */
function isPlainHttpLocalhost(req: NextRequest): boolean {
  const { protocol, hostname } = req.nextUrl;
  return (
    protocol === "http:" &&
    (hostname === "localhost" || hostname === "127.0.0.1")
  );
}

export function guestCookieOptions(req: NextRequest): {
  httpOnly: true;
  sameSite: "lax";
  path: "/";
  maxAge: number;
  secure: boolean;
} {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: GUEST_COOKIE_MAX_AGE_SECONDS,
    secure: !isPlainHttpLocalhost(req),
  };
}
