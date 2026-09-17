/**
 * Identity tokens (finding 1): a short-TTL, HMAC-SHA256-signed credential
 * proving "this caller is player X", required by EVERY lobby HTTP route
 * (`POST /lobby`, `POST /lobby/:code/join`, `POST /lobby/:code/ready`,
 * `GET /lobby/:code`) and the match WebSocket upgrade (both a fresh
 * connect and a reconnect — see `@gom/protocol`'s `formatWsSubprotocol`).
 *
 * Before this existed, every lobby route trusted a `playerId` the CALLER
 * supplied in a request body or query string — meaning anyone who learned
 * a room code (a 6-character string handed out to both players to share)
 * could read both seats' player ids, join or ready AS the other seat
 * (overwriting their deck), and harvest their match ticket by asking for
 * their state with `?playerId=<victim>`. An identity token closes all of
 * that: `verifyIdentity`'s returned `playerId` REPLACES whatever the
 * request body/query claims, never merges with or defers to it.
 *
 * Minted by stage 4b's Next.js route (`apps/web`, not built in this
 * stage) — see `apps/match/README.md`'s "Identity token contract for
 * stage 4b" section for exactly what that route must do before minting
 * one. `apps/match` NEVER mints its own identity tokens; it only verifies
 * ones handed to it.
 *
 * HTTP: `Authorization: Bearer <token>`. WebSocket: `identity.<token>` in
 * `Sec-WebSocket-Protocol` (browsers cannot set arbitrary headers on a
 * WebSocket upgrade request, so the subprotocol list is the only place a
 * credential can travel — same reasoning `ticket.ts` already documents).
 *
 * `aud: "gom-lobby"` (domain separation, mirrored in `ticket.ts`'s
 * `aud: "gom-match"`): checked on verify so a match ticket — a different
 * claim shape AND a different audience — can never be accepted as
 * identity, and vice versa.
 */
import { signPayload, verifySignedPayload } from "./webCrypto";

export interface IdentityPayload {
  /** The authenticated player id: a wallet address (lowercased) or a
   * `guest:<uuid>` id issued behind stage 4b's dev-only guest flag. */
  sub: string;
  /** Unix seconds, issued-at. */
  iat: number;
  /** Unix seconds, expiry — checked with `<=`, same convention as
   * `ticket.ts::TicketPayload.exp`. */
  exp: number;
  /** Domain separator — always `"gom-lobby"`. */
  aud: "gom-lobby";
}

export const IDENTITY_AUD = "gom-lobby" as const;

export type VerifyIdentityResult =
  | { ok: true; payload: IdentityPayload }
  | {
      ok: false;
      reason: "MISSING" | "MALFORMED" | "BAD_SIGNATURE" | "EXPIRED";
    };

function isIdentityPayload(value: unknown): value is IdentityPayload {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.sub === "string" &&
    v.sub.length > 0 &&
    typeof v.iat === "number" &&
    Number.isFinite(v.iat) &&
    typeof v.exp === "number" &&
    Number.isFinite(v.exp) &&
    v.aud === IDENTITY_AUD
  );
}

export async function mintIdentity(
  payload: IdentityPayload,
  secret: string,
): Promise<string> {
  return signPayload(payload, secret);
}

export async function verifyIdentity(
  token: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<VerifyIdentityResult> {
  const verified = await verifySignedPayload(token, secret);
  if (!verified.ok) return { ok: false, reason: verified.reason };

  let payload: unknown;
  try {
    payload = JSON.parse(verified.payloadJson);
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }
  if (!isIdentityPayload(payload)) return { ok: false, reason: "MALFORMED" };
  if (payload.exp <= nowSeconds) return { ok: false, reason: "EXPIRED" };

  return { ok: true, payload };
}

/** Extracts the bearer token from an `Authorization` header, or `null` if
 * absent/malformed. Used by every lobby HTTP route (`index.ts`). */
export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization");
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/);
  return match ? match[1]!.trim() || null : null;
}

export interface IdentityAuthOk {
  ok: true;
  playerId: string;
}
export interface IdentityAuthFail {
  ok: false;
  status: 401;
  error: string;
}
export type IdentityAuthResult = IdentityAuthOk | IdentityAuthFail;

/**
 * The one call site every HTTP lobby route makes at the top of its
 * handler: `verifyIdentity(request, env) -> {playerId} or 401`, per
 * finding 1's exact wording. Never reads a body/query `playerId` — the
 * returned `playerId` is the ONLY authoritative source from here on.
 */
export async function verifyIdentityFromRequest(
  request: Request,
  secret: string,
): Promise<IdentityAuthResult> {
  const token = extractBearerToken(request);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: "missing Authorization: Bearer <identity token>",
    };
  }
  const result = await verifyIdentity(token, secret);
  if (!result.ok) {
    return {
      ok: false,
      status: 401,
      error: `invalid identity: ${result.reason}`,
    };
  }
  return { ok: true, playerId: result.payload.sub };
}
