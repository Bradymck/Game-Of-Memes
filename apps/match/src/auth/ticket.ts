/**
 * Match tickets: a short-TTL, HMAC-SHA256-signed, single-use credential a
 * client presents (via `Sec-WebSocket-Protocol`, never a query string — see
 * `@gom/protocol`'s `formatWsSubprotocol`) to open the WebSocket for one
 * seat of one match, on a FRESH connect only. Minted by the `Lobby` DO once
 * both seats are ready (`durable/Lobby.ts`), verified by the Worker router
 * (`index.ts`) before it ever forwards the upgrade to `MatchRoom`.
 * `MatchRoom` itself then enforces single-use (`jti` seen before -> reject)
 * and seat eviction (`durable/MatchRoom.ts`) — this file only mints/
 * verifies the signature, expiry, audience, and shape; it has no notion of
 * "already used".
 *
 * Reconnecting no longer uses a ticket at all (finding 3): the rotating,
 * bearer-only reconnect token this file used to mint (`generateReconnectToken`)
 * is gone — a leaked one was a permanent, unrecoverable seat takeover with
 * no way for the real owner to reclaim it. Reconnect now re-presents the
 * SAME identity token (`auth/identity.ts`) used everywhere else, which
 * `MatchRoom` checks against the seat's own player id — nothing here to
 * rotate, nothing to leak that grants more than the identity already does.
 *
 * `aud: "gom-match"` (finding 1's domain separation): checked on verify so
 * an identity token (`aud: "gom-lobby"`, structurally different anyway —
 * see `identity.ts`) can never be accepted as a ticket, and vice versa.
 */
import { base64UrlEncode, signPayload, verifySignedPayload } from "./webCrypto";

export interface TicketPayload {
  matchId: string;
  playerId: string;
  /** Unique per minted ticket — the single-use handle `MatchRoom` records
   * in its `seats` table to reject a replayed ticket (HARD RULE: ticket
   * replay must be rejected; see `__tests__/security.test.ts`). */
  jti: string;
  /** Unix seconds, issued-at (residual 3: same TTL discipline as identity
   * tokens — see `identity.ts`'s matching field and `verifyTicket` below). */
  iat: number;
  /** Unix seconds. Checked with `<=` (a ticket expires exactly at `exp`,
   * not one tick after) against the `now` the caller supplies — the DO
   * never reads wall-clock itself for game rules, but a ticket's expiry
   * check happens in the Worker/DO's own auth layer, not inside
   * `@gom/engine`, so this is not a "wall-clock in the rules" violation. */
  exp: number;
  /** Domain separator — always `"gom-match"`. See this file's own doc
   * comment and `identity.ts`'s matching comment for why this exists. */
  aud: "gom-match";
}

export const TICKET_AUD = "gom-match" as const;

/** Residual 3: the maximum lifetime (`exp - iat`) a minted match ticket
 * may claim — much shorter than an identity token's, since a ticket is
 * only ever meant to bridge "lobby readied" to "WebSocket connected"
 * (`Lobby.ts` mints with a 30s TTL today; this is the hard ceiling, not
 * the normal value). */
export const TICKET_MAX_TTL_SECONDS = 120; // 2 minutes

/** Same clock-drift allowance as `identity.ts`'s constant of the same
 * name — see that file's doc comment. */
const CLOCK_SKEW_SECONDS = 30;

export type VerifyTicketResult =
  | { ok: true; payload: TicketPayload }
  | {
      ok: false;
      reason:
        | "MALFORMED"
        | "BAD_SIGNATURE"
        | "EXPIRED"
        | "IAT_INVALID"
        | "TTL_EXCEEDED";
    };

function isTicketPayload(value: unknown): value is TicketPayload {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.matchId === "string" &&
    typeof v.playerId === "string" &&
    typeof v.jti === "string" &&
    typeof v.iat === "number" &&
    Number.isFinite(v.iat) &&
    typeof v.exp === "number" &&
    Number.isFinite(v.exp) &&
    v.aud === TICKET_AUD
  );
}

export async function mintTicket(
  payload: TicketPayload,
  secret: string,
): Promise<string> {
  return signPayload(payload, secret);
}

/**
 * Verifies signature, shape, audience, and expiry, in that order. Does NOT
 * check single-use — that's `MatchRoom`'s `seats`/`usedJtis` bookkeeping,
 * since only the DO instance for this specific match can know whether a
 * `jti` has been consumed before.
 */
export async function verifyTicket(
  token: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  maxTtlSeconds: number = TICKET_MAX_TTL_SECONDS,
): Promise<VerifyTicketResult> {
  const verified = await verifySignedPayload(token, secret);
  if (!verified.ok) return { ok: false, reason: verified.reason };

  let payload: unknown;
  try {
    payload = JSON.parse(verified.payloadJson);
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }
  if (!isTicketPayload(payload)) return { ok: false, reason: "MALFORMED" };
  if (payload.exp <= nowSeconds) return { ok: false, reason: "EXPIRED" };

  // Residual 3: same TTL discipline as `identity.ts::verifyIdentity` —
  // see that function's matching checks for why both an `iat`-relative
  // and a `nowSeconds`-relative ceiling are enforced.
  if (payload.iat > nowSeconds + CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: "IAT_INVALID" };
  }
  if (payload.exp - payload.iat > maxTtlSeconds) {
    return { ok: false, reason: "TTL_EXCEEDED" };
  }
  if (payload.exp > nowSeconds + maxTtlSeconds + CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: "TTL_EXCEEDED" };
  }

  return { ok: true, payload };
}

export function generateJti(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}
