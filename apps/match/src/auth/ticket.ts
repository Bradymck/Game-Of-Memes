/**
 * Match tickets: a short-TTL, HMAC-SHA256-signed, single-use credential a
 * client presents (via `Sec-WebSocket-Protocol`, never a query string — see
 * `protocol/lobby.ts::formatWsSubprotocol`) to open the WebSocket for one
 * seat of one match. Minted by the `Lobby` DO once both seats are ready
 * (`durable/Lobby.ts`), verified by the Worker router (`index.ts`) before
 * it ever forwards the upgrade to `MatchRoom`. `MatchRoom` itself then
 * enforces single-use (`jti` seen before -> reject) and seat eviction
 * (`durable/MatchRoom.ts`) — this file only mints/verifies the signature,
 * expiry, and shape; it has no notion of "already used".
 *
 * Uses the Workers runtime's native Web Crypto (`crypto.subtle`) — no
 * Node `crypto`, no third-party JWT library. The token is NOT a JWT (no
 * header, no alg-confusion surface): `<base64url(payload json)>.
 * <base64url(hmac-sha256 signature)>`, always HMAC-SHA256, always this
 * one shape.
 */

export interface TicketPayload {
  matchId: string;
  playerId: string;
  /** Unique per minted ticket — the single-use handle `MatchRoom` records
   * in its `seats` table to reject a replayed ticket (HARD RULE: ticket
   * replay must be rejected; see `__tests__/security.test.ts`). */
  jti: string;
  /** Unix seconds. Checked with `<=` (a ticket expires exactly at `exp`,
   * not one tick after) against the `now` the caller supplies — the DO
   * never reads wall-clock itself for game rules, but a ticket's expiry
   * check happens in the Worker/DO's own auth layer, not inside
   * `@gom/engine`, so this is not a "wall-clock in the rules" violation. */
  exp: number;
}

export type VerifyTicketResult =
  | { ok: true; payload: TicketPayload }
  | { ok: false; reason: "MALFORMED" | "BAD_SIGNATURE" | "EXPIRED" };

function isTicketPayload(value: unknown): value is TicketPayload {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.matchId === "string" &&
    typeof v.playerId === "string" &&
    typeof v.jti === "string" &&
    typeof v.exp === "number" &&
    Number.isFinite(v.exp)
  );
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64UrlDecode(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padLength = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLength);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function importHmacKey(
  secret: string,
  usages: string[],
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages,
  );
}

export async function mintTicket(
  payload: TicketPayload,
  secret: string,
): Promise<string> {
  const payloadB64 = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const key = await importHmacKey(secret, ["sign"]);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payloadB64),
  );
  const signatureB64 = base64UrlEncode(new Uint8Array(signature));
  return `${payloadB64}.${signatureB64}`;
}

/**
 * Verifies signature (via `crypto.subtle.verify` — the runtime's own
 * constant-time comparison, not a hand-rolled string diff), shape, and
 * expiry, in that order. Does NOT check single-use — that's `MatchRoom`'s
 * `seats`/`usedJtis` bookkeeping, since only the DO instance for this
 * specific match can know whether a `jti` has been consumed before.
 */
export async function verifyTicket(
  token: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<VerifyTicketResult> {
  const parts = token.split(".");
  if (parts.length !== 2 || parts[0].length === 0 || parts[1].length === 0) {
    return { ok: false, reason: "MALFORMED" };
  }
  const [payloadB64, signatureB64] = parts;

  const key = await importHmacKey(secret, ["verify"]);
  let signatureValid: boolean;
  try {
    signatureValid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlDecode(signatureB64),
      new TextEncoder().encode(payloadB64),
    );
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }
  if (!signatureValid) return { ok: false, reason: "BAD_SIGNATURE" };

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64)));
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }
  if (!isTicketPayload(payload)) return { ok: false, reason: "MALFORMED" };
  if (payload.exp <= nowSeconds) return { ok: false, reason: "EXPIRED" };

  return { ok: true, payload };
}

/**
 * Generates a fresh opaque reconnect token — NOT HMAC-signed, since it's
 * never presented across a trust boundary the way a ticket is: it's
 * minted by `MatchRoom` itself, stored in its own `seats` table, and
 * compared byte-for-byte against whatever a reconnecting client presents
 * back to that SAME durable object instance (see `durable/MatchRoom.ts`).
 * Rotated (a brand new one replaces the old) on every successful
 * reconnect, per the plan's "rotating reconnect token per seat" rule.
 */
export function generateReconnectToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export function generateJti(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}
