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
 * Lives in `@gom/protocol` (stage 4b1 moved this file here, out of
 * `apps/match`, so the minting side and the verifying side share ONE
 * implementation instead of two hand-synced copies) so both
 * `apps/web/app/api/lobby/identity/route.ts` (the ONLY place that mints
 * one — see that file and `apps/match/README.md`'s "Identity token
 * contract for stage 4b" section) and `apps/match` (which only ever
 * verifies) import the exact same `signPayload`/`verifySignedPayload`
 * primitives. Pure Web Crypto (`crypto.subtle`, `TextEncoder`, `btoa`/
 * `atob`) — no Node-only API, no Workers-only API — so this runs
 * identically in a Cloudflare Worker and in Next.js's Node 22 runtime.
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

/** Review finding #2 (BLOCKER): kept in sync with `./lobby.ts`'s own
 * `IdentityPayloadSchema.wallets.max(...)` — see that file's doc comment
 * for the full reasoning. Duplicated here (rather than imported) because
 * `auth/identity.ts` predates `lobby.ts` in this package's dependency
 * order and this whole file is deliberately kept free of a `lobby.ts`
 * import; `__tests__/identity.test.ts` pins both constants equal so they
 * can never silently drift. */
export const IDENTITY_MAX_WALLETS = 5;

/** Residual 2 (MEDIUM): every entry in `wallets` must be a lowercase
 * `0x` + 40 lowercase-hex-digit EVM address — the exact shape
 * `apps/web`'s `PrivyVerifier`/`normalizeWallets` already guarantees it
 * mints. Before this, `isValidWalletsField` only checked "is a non-empty
 * string", so a token whose `wallets` claimed e.g. `["not-an-address"]`
 * or a mixed-case/checksummed address still verified — harmless on its
 * own (downstream ownership comparisons would just never match anything
 * real), but a real address-format guard belongs at every layer that
 * accepts this field as untrusted input, not only at the one place that
 * happens to mint it correctly today. Kept in sync with `./lobby.ts`'s
 * own `WALLET_ADDRESS_PATTERN` (same duplication reasoning as
 * `IDENTITY_MAX_WALLETS` above — `__tests__/identity.test.ts` pins both
 * patterns' `.source` equal). */
export const WALLET_ADDRESS_PATTERN = /^0x[0-9a-f]{40}$/;

export interface IdentityPayload {
  /** The authenticated player's user id — a Privy DID (e.g.
   * `did:privy:clxxxx...`) or a `guest:<uuid>` id issued behind the
   * dev-only guest flag. REVIEW FINDING #2 (BLOCKER): this is NEVER a
   * wallet address — a Privy DID cannot be compared against an on-chain
   * `ownerOf` result. See `wallets` below for the field that actually
   * carries ownership-capable addresses. */
  sub: string;
  /** Review finding #2 (BLOCKER, new field): every wallet address linked
   * to this user at mint time (embedded + external Privy accounts),
   * lowercased, bounded to `IDENTITY_MAX_WALLETS`. Empty (`[]`) for a
   * guest identity, which by construction owns no wallet and therefore no
   * NFT — `apps/match`'s `resolvePendingCards` must treat an empty
   * `wallets` array as "this identity can never own a pending card",
   * never fall back to comparing `sub`. */
  wallets: string[];
  /** Unix seconds, issued-at. */
  iat: number;
  /** Unix seconds, expiry — checked with `<=`, same convention as
   * `ticket.ts::TicketPayload.exp`. */
  exp: number;
  /** Domain separator — always `"gom-lobby"`. */
  aud: "gom-lobby";
  /** Finding 9: a second, explicit domain tag — `apps/web/lib/identity/
   * guestCookie.ts`'s dev-guest cookie is signed with this SAME
   * `LOBBY_IDENTITY_SECRET` (via these same `signPayload`/
   * `verifySignedPayload` primitives), so relying on shape/`aud` alone to
   * keep the two kinds apart is fragile-by-construction rather than
   * deliberate. `verifyIdentity` below rejects anything whose `typ` isn't
   * exactly `"identity"` — a guest cookie payload can never verify as an
   * identity token, and vice versa, checked explicitly rather than
   * incidentally. */
  typ: "identity";
}

export const IDENTITY_AUD = "gom-lobby" as const;
export const IDENTITY_TYP = "identity" as const;

/** Residual 3: the maximum lifetime (`exp - iat`) a minted identity token
 * may claim, and the ceiling `verifyIdentity` also applies to how far
 * `exp` may sit beyond `nowSeconds`. `exp` alone was never a real limit —
 * a misconfigured or compromised stage-4b minter could hand out a token
 * with `exp` days out and this verifier had no way to notice. Stage 4b's
 * Next.js route must mint well under this (see `apps/match/README.md`'s
 * "Identity token contract for stage 4b"). */
export const IDENTITY_MAX_TTL_SECONDS = 600; // 10 minutes

/** A small, deliberate allowance for real clock drift between whatever
 * minted the token (stage 4b's Next.js route, a different process/host)
 * and this verifier — not a loophole: it only ever makes the "too far in
 * the future" checks below SLIGHTLY more lenient, never the expiry check
 * itself (`exp <= nowSeconds` is unaffected). */
const CLOCK_SKEW_SECONDS = 30;

export type VerifyIdentityResult =
  | { ok: true; payload: IdentityPayload }
  | {
      ok: false;
      reason:
        | "MISSING"
        | "MALFORMED"
        | "BAD_SIGNATURE"
        | "EXPIRED"
        | "IAT_INVALID"
        | "TTL_EXCEEDED";
    };

function isValidWalletsField(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= IDENTITY_MAX_WALLETS &&
    value.every((w) => typeof w === "string" && WALLET_ADDRESS_PATTERN.test(w))
  );
}

function isIdentityPayload(value: unknown): value is IdentityPayload {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.sub === "string" &&
    v.sub.length > 0 &&
    isValidWalletsField(v.wallets) &&
    typeof v.iat === "number" &&
    Number.isFinite(v.iat) &&
    typeof v.exp === "number" &&
    Number.isFinite(v.exp) &&
    v.aud === IDENTITY_AUD &&
    v.typ === IDENTITY_TYP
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
  maxTtlSeconds: number = IDENTITY_MAX_TTL_SECONDS,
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

  // Residual 3: `iat` claimed further in the future than a real clock
  // could explain is never legitimate — either the minter is broken or
  // the token was crafted by hand (still can't forge the signature, but a
  // buggy minter is exactly what this guards against).
  if (payload.iat > nowSeconds + CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: "IAT_INVALID" };
  }
  // The token's own claimed lifetime must not exceed the ceiling...
  if (payload.exp - payload.iat > maxTtlSeconds) {
    return { ok: false, reason: "TTL_EXCEEDED" };
  }
  // ...and independently, `exp` itself must not sit further out than the
  // ceiling allows from THIS verifier's own clock — defense in depth
  // alongside the `iat`-relative check above, so a verifier with a
  // slow/behind clock can't be tricked into treating "in the future" as
  // "recently issued".
  if (payload.exp > nowSeconds + maxTtlSeconds + CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: "TTL_EXCEEDED" };
  }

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
  /** Review finding #2 (BLOCKER, new field): the verified identity's
   * linked wallet addresses (`[]` for a guest) — `apps/match/src/
   * index.ts` forwards this to the `Lobby` DO (`handleJoin`) so ownership
   * checks in `resolvePendingCards` compare against real wallets, never
   * `playerId`. */
  wallets: string[];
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
  return {
    ok: true,
    playerId: result.payload.sub,
    wallets: result.payload.wallets,
  };
}
