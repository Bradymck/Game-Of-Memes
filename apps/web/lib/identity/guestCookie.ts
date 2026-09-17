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
import { signPayload, verifySignedPayload } from "@gom/protocol";

export const GUEST_COOKIE_NAME = "gom_pvp_guest";

/** Matches `LOBBY_IDENTITY_SECRET`'s own TTL discipline (see `route.ts`) —
 * the cookie is re-signed with a fresh expiry on every dev-guest request,
 * so a returning guest's cookie never actually goes stale in practice;
 * this is just the ceiling on how long a single signed value is honored
 * if the browser is closed and reopened without ever hitting the route
 * again in between. */
const GUEST_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days

interface GuestCookiePayload {
  guestId: string;
  iat: number;
}

function isGuestCookiePayload(value: unknown): value is GuestCookiePayload {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.guestId === "string" &&
    v.guestId.startsWith("guest:") &&
    typeof v.iat === "number"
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
 * its `guestId` when valid; mints a fresh, random `guest:<uuid>` and signs
 * it otherwise (missing cookie, tampered value, or a signature made with a
 * since-rotated secret). Never throws — a verification failure is treated
 * as "no cookie yet", the same as a first-ever visit.
 */
export async function resolveGuestId(
  existingCookieValue: string | undefined,
  secret: string,
): Promise<ResolvedGuest> {
  if (existingCookieValue) {
    const verified = await verifySignedPayload(existingCookieValue, secret);
    if (verified.ok) {
      try {
        const parsed: unknown = JSON.parse(verified.payloadJson);
        if (isGuestCookiePayload(parsed)) {
          // Re-sign with a fresh `iat` so the cookie's effective expiry
          // slides forward on every visit, but the `guestId` itself never
          // changes for as long as the browser keeps presenting it.
          const cookieValue = await signPayload(
            { guestId: parsed.guestId, iat: Math.floor(Date.now() / 1000) },
            secret,
          );
          return { guestId: parsed.guestId, cookieValue, isNew: false };
        }
      } catch {
        // Malformed JSON payload — fall through to minting a new guest.
      }
    }
  }

  const guestId = `guest:${crypto.randomUUID()}`;
  const cookieValue = await signPayload(
    { guestId, iat: Math.floor(Date.now() / 1000) },
    secret,
  );
  return { guestId, cookieValue, isNew: true };
}

export const guestCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: GUEST_COOKIE_MAX_AGE_SECONDS,
};
