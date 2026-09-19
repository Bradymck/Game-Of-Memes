import { z } from "zod";
import { DEFAULT_RULESET } from "@gom/engine";
import { PROTOCOL_VERSION } from "./version";

/**
 * Lobby REST shapes (`apps/match/src/index.ts`'s `POST /lobby`, `POST
 * /lobby/:code/join`, `GET /lobby/:code`, `POST /lobby/:code/ready`), the
 * identity-token payload every one of those routes (plus the match
 * WebSocket) now requires, and the match ticket payload minted on
 * both-ready. Room codes are 6 characters from an alphabet without
 * `0/O/1/I/L` (ambiguous glyphs), generated fresh here per stage 4b/4a's
 * own `crypto.getRandomValues` call — this schema only validates the
 * *shape*, not the alphabet.
 */

export const ROOM_CODE_LENGTH = 6;

export const RoomCodeSchema = z
  .string()
  .length(ROOM_CODE_LENGTH)
  .regex(/^[A-Z0-9]+$/, "room code must be uppercase alphanumeric");

export const CreateLobbyResponseSchema = z.object({
  roomCode: RoomCodeSchema,
  lobbyId: z.string(),
});
export type CreateLobbyResponse = z.infer<typeof CreateLobbyResponseSchema>;

/**
 * `playerId` is deliberately NOT a field here (finding 1): before this
 * change a client could pass ANY `playerId` in the body and join lobby
 * seats on someone else's behalf. The Worker now verifies an identity
 * token (`Authorization: Bearer <token>` — see `IdentityPayloadSchema`
 * below) and uses ONLY the verified `sub` as the joining player's id; a
 * body carrying an unrecognized `playerId` key fails `.strict()` outright
 * rather than being silently ignored, so a stale client integration finds
 * out immediately instead of quietly acting on the wrong assumption.
 * `deck` is capped (finding 7: unbounded deck at join let a client send an
 * arbitrarily large array/strings before `validateDeck` ever ran at
 * `ready`) — `.max(deckSize)` items; `apps/match`'s `Lobby` DO
 * additionally runs the real `validateDeck` at JOIN time now, not only at
 * ready.
 *
 * Phase 2c: a deck ENTRY is either a plain definitionId string (a
 * starter or already-PUBLISHED card — the server trusts nothing extra
 * about these beyond what `validateDeckAgainstFormat` already checks), or
 * a `PendingDeckEntrySchema` object carrying the owned NFT reference
 * behind a claimed PENDING id (a design resolved locally but not yet in
 * the published content manifest — see `@gom/content`'s
 * `resolveOwnedInstances`). The server (`apps/match/src/content/
 * resolvePending.ts`) NEVER trusts the client's own `definitionId` claim
 * for one of these — it independently re-derives the id from
 * `contractAddress`/`tokenId` (on-chain ownership + the vendor's resolved
 * metadata) and rejects the whole deck (`INVALID_DECK_CLAIM`) if the
 * claim doesn't match. A definitionId can run longer than a UUID once a
 * rich design's picked name is folded in (`"<slug>/<name>-<hex8>"`) —
 * `.max(160)` is generous headroom above the longest real id observed
 * (43 chars as of Phase 2c) without being effectively unbounded.
 */
const DEFINITION_ID_MAX_LENGTH = 160;

export const PendingDeckEntrySchema = z
  .object({
    definitionId: z.string().min(1).max(DEFINITION_ID_MAX_LENGTH),
    contractAddress: z
      .string()
      .regex(
        /^0x[0-9a-fA-F]{40}$/,
        "contractAddress must be 0x + 40 hex chars",
      ),
    tokenId: z.string().min(1).max(78),
  })
  .strict();
export type PendingDeckEntry = z.infer<typeof PendingDeckEntrySchema>;

export const DeckEntrySchema = z.union([
  z.string().min(1).max(DEFINITION_ID_MAX_LENGTH),
  PendingDeckEntrySchema,
]);
export type DeckEntry = z.infer<typeof DeckEntrySchema>;

/** The definitionId a `DeckEntry` claims — the CLAIM only; the server
 * never trusts this alone for a `PendingDeckEntry` (see the schema's own
 * doc comment above) — `validateDeckAgainstFormat`'s structural checks
 * (size, copy caps, known-id lookup) run against this claimed id for
 * every entry, while `resolvePending.ts` separately re-derives and
 * verifies it for the pending ones. */
export function deckEntryDefinitionId(entry: DeckEntry): string {
  return typeof entry === "string" ? entry : entry.definitionId;
}

export const JoinLobbyRequestSchema = z
  .object({
    deck: z.array(DeckEntrySchema).max(DEFAULT_RULESET.deckSize),
  })
  .strict();
export type JoinLobbyRequest = z.infer<typeof JoinLobbyRequestSchema>;

export const LobbyStatusSchema = z.enum([
  "waiting",
  "connected",
  "ready",
  "started",
  "expired",
]);
export type LobbyStatus = z.infer<typeof LobbyStatusSchema>;

/**
 * `seat`/`you` replace a raw `playerId` (finding 1's "sanitized lobby
 * state never lists the other seat's raw playerId" requirement, and
 * finding 15's hygiene follow-up): `seat` is assignment-order position
 * ("p1" went first, "p2" second — matching `Lobby.ts`'s `seatOrder`
 * convention, unrelated to either seat's REAL player id, which might be a
 * wallet address), `you` is `true` only for the seat belonging to
 * whichever identity the response is being built for. This is the one
 * piece of "whose seat is this" information the wire ever carries again;
 * a caller learns nothing about the OTHER seat's real identity from a
 * `GET /lobby/:code` poll.
 */
export const LobbySeatSchema = z.object({
  seat: z.enum(["p1", "p2"]),
  ready: z.boolean(),
  hasTicket: z.boolean(),
  you: z.boolean(),
});
export type LobbySeat = z.infer<typeof LobbySeatSchema>;

export const LobbyStateResponseSchema = z.object({
  roomCode: RoomCodeSchema,
  status: LobbyStatusSchema,
  seats: z.array(LobbySeatSchema),
  matchId: z.string().optional(),
  /** The CALLING (verified-identity) seat's own not-yet-consumed match
   * ticket, present only once `status === "started"` and only in the
   * response to the identity that owns it — a poller's own next
   * `GET /lobby/:code` is how the seat that didn't happen to make the
   * pair-completing `ready` call learns its match started and gets a
   * ticket for it. Never the other seat's ticket. */
  ticket: z.string().optional(),
});
export type LobbyStateResponse = z.infer<typeof LobbyStateResponseSchema>;

/** No fields at all (finding 1, same reasoning as `JoinLobbyRequestSchema`
 * above): which seat is readying is entirely determined by the verified
 * identity token, never a request body. `.strict()` so a stray `playerId`
 * (or anything else) in the body is a hard 400, not a silent no-op. */
export const ReadyRequestSchema = z.object({}).strict();
export type ReadyRequest = z.infer<typeof ReadyRequestSchema>;

/**
 * What `POST /lobby/:code/ready` returns to the caller's own seat once
 * both seats are ready: the freshly created `MatchRoom`'s id and a
 * single-use ticket for exactly that seat (`auth/ticket.ts::mintTicket`).
 * The plan calls for delivering this "to each seat on their next poll" —
 * `apps/match`'s `Lobby` DO stores one per seat and this is what a
 * poll of `GET /lobby/:code` (or the `ready` response itself, for the
 * caller that completes the pair) hands back.
 */
export const MatchTicketPayloadSchema = z.object({
  matchId: z.string(),
  playerId: z.string(),
  jti: z.string(),
  exp: z.number().int().positive(),
  /** Domain separator (finding 1's "domain-separated: different prefix/
   * aud so a ticket cannot be used as identity and vice versa"). A ticket
   * whose `aud` isn't exactly `"gom-match"` is rejected by
   * `auth/ticket.ts::verifyTicket` even if its signature is otherwise
   * valid — this is what stops a leaked/forwarded IDENTITY token (`aud:
   * "gom-lobby"`, see `IdentityPayloadSchema` below) from ever being
   * accepted as a match ticket, and vice versa. */
  aud: z.literal("gom-match"),
});
export type MatchTicketPayload = z.infer<typeof MatchTicketPayloadSchema>;

/**
 * Review finding #2 (BLOCKER): the maximum number of linked wallet
 * addresses an identity token may carry — bounded so a pathological Privy
 * account (or a buggy/compromised minter) can't blow up the token size or
 * the per-token ownership-check cost in `resolvePendingCards`. Five
 * covers every real embedded+external linked-wallet combination Privy's
 * own dashboard supports today with headroom to spare.
 */
export const IDENTITY_MAX_WALLETS = 5;

/** Residual 2 (MEDIUM): every `wallets` entry must be a lowercase `0x` +
 * 40 lowercase-hex-digit EVM address — the exact shape `apps/web`'s
 * `PrivyVerifier`/`normalizeWallets` mints. Duplicated in
 * `./auth/identity.ts` (same dependency-order reasoning as
 * `IDENTITY_MAX_WALLETS` above; `__tests__/identity.test.ts` pins both
 * patterns' `.source` equal) rather than imported, and re-exported here
 * so `apps/match`'s `Lobby.ts` can reuse this ONE pattern for its own
 * defense-in-depth `parseWalletsHeader` check instead of a third,
 * independently-drifting copy. */
export const WALLET_ADDRESS_PATTERN = /^0x[0-9a-f]{40}$/;

/**
 * The identity credential (finding 1) every lobby HTTP route and the match
 * WebSocket now requires — `Authorization: Bearer <token>` for HTTP,
 * `identity.<token>` in `Sec-WebSocket-Protocol` for the WS upgrade (see
 * `formatWsSubprotocol`/`parseWsSubprotocol` below). Minted by
 * `apps/web`'s `POST /api/lobby/identity` route AFTER it verifies the
 * caller's Privy access token (or, behind a dev-only flag, issues a guest
 * identity) — never by `apps/match` itself, and never accepted from an
 * unauthenticated caller.
 *
 * REVIEW FINDING #2 (BLOCKER, fixed) — `sub` IS NOT A WALLET ADDRESS: it
 * is the authenticated player's stable USER id — a Privy user id (DID,
 * e.g. `did:privy:clxxxx...`) or a `guest:<uuid>` id issued behind the
 * dev-only guest flag. A Privy DID can never be compared against an
 * on-chain `ownerOf` result, so before this fix `apps/match`'s
 * `resolvePendingCards` compared `sub` to a token's on-chain owner and
 * ownership could NEVER pass for a real player — a real, live-blocking
 * bug, not a theoretical one. `wallets` (below) is the ONLY field that
 * carries actual ownership-capable wallet addresses; `resolvePendingCards`
 * must check `wallets`, never `sub`.
 */
export const IdentityPayloadSchema = z.object({
  /** Subject — the authenticated player's user id (a Privy DID or a dev
   * guest id), NEVER a wallet address — see this schema's own doc comment
   * above. Named `sub`/`aud`/`iat`/`exp` (not `playerId`/`matchId`/...) on
   * purpose: these are the standard claim names, signaling "this is an
   * identity credential", structurally distinct from `TicketPayload`'s
   * match-scoped claim names even before the `aud` literal is checked. */
  sub: z.string().min(1),
  /** Review finding #2 (BLOCKER, new field): every wallet address linked
   * to this user's Privy account at mint time (embedded AND external —
   * see `apps/web`'s `PrivyVerifier.verify()` doc comment for how these
   * are resolved), lowercased, bounded to `IDENTITY_MAX_WALLETS`. Empty
   * for a guest identity — a guest has no linked wallet and therefore can
   * never own an NFT, so `resolvePendingCards` must reject (never
   * silently allow) a guest's attempt to submit a pending card. This is
   * the ONLY field `resolvePendingCards`'s ownership check may compare a
   * token's on-chain `ownerOf` result against. */
  wallets: z
    .array(z.string().regex(WALLET_ADDRESS_PATTERN))
    .max(IDENTITY_MAX_WALLETS),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  aud: z.literal("gom-lobby"),
  /** Finding 9: kept in sync with `auth/identity.ts`'s own `IdentityPayload`
   * interface (see that file's doc comment on this field) — the two are
   * meant to stay structurally identical (`index.ts` intentionally
   * re-exports only this schema-derived type under the `IdentityPayload`
   * name). */
  typ: z.literal("identity"),
});
export type IdentityPayload = z.infer<typeof IdentityPayloadSchema>;

export const ReadyResponseSchema = z.object({
  status: LobbyStatusSchema,
  matchId: z.string().optional(),
  ticket: z.string().optional(),
});
export type ReadyResponse = z.infer<typeof ReadyResponseSchema>;

/**
 * The `Sec-WebSocket-Protocol` value a client presents to `GET /match/:id/
 * ws`: always `gom.v<PROTOCOL_VERSION>, identity.<token>` (the identity
 * token — finding 1 — required for both a fresh connect AND a reconnect),
 * with `, ticket.<token>` appended ONLY on a fresh connect (the single-use
 * ticket minted by `POST /lobby/:code/ready`). A reconnect carries no
 * ticket segment at all (finding 3: the old rotating, bearer-only
 * reconnect token is gone — the identity token alone, checked against the
 * seat's own player id by `MatchRoom`, is what authorizes a reconnect now,
 * and it can't be replayed by anyone else to steal the seat the way a
 * bare bearer token could). Encoded as a plain string on the wire
 * (subprotocol headers are comma-separated tokens, not JSON) — these
 * helpers document/validate the shape, nothing here is sent as JSON.
 */
export function formatWsSubprotocol(
  identityToken: string,
  ticketToken?: string,
): string {
  const parts = [`gom.v${PROTOCOL_VERSION}`, `identity.${identityToken}`];
  if (ticketToken) parts.push(`ticket.${ticketToken}`);
  return parts.join(", ");
}

export interface ParsedWsSubprotocol {
  version: number;
  identityToken: string;
  /** `null` on a reconnect (no ticket segment present). */
  ticketToken: string | null;
}

/**
 * Parses `formatWsSubprotocol`'s output back apart. Returns `null` for
 * anything that doesn't match exactly — including a version segment like
 * `"gom.v1junk"` (finding 14's `parseWsSubprotocol` bug: the previous
 * implementation fed the trailing text straight into `Number.parseInt`,
 * which happily parses `"1junk"` as `1` and ignores everything after,
 * silently accepting a malformed version token). The version segment is
 * now matched against a full `^gom\.v(\d+)$` anchor, so only an EXACT
 * `gom.v<digits>` token is ever accepted.
 */
export function parseWsSubprotocol(
  header: string | null,
): ParsedWsSubprotocol | null {
  if (!header) return null;
  const parts = header.split(",").map((p) => p.trim());

  const versionPart = parts.find((p) => p.startsWith("gom.v"));
  if (!versionPart) return null;
  const versionMatch = versionPart.match(/^gom\.v(\d+)$/);
  if (!versionMatch) return null;
  const version = Number.parseInt(versionMatch[1]!, 10);
  if (!Number.isFinite(version)) return null;

  const identityPart = parts.find((p) => p.startsWith("identity."));
  if (!identityPart) return null;
  const identityToken = identityPart.slice("identity.".length);
  if (identityToken.length === 0) return null;

  const ticketPart = parts.find((p) => p.startsWith("ticket."));
  let ticketToken: string | null = null;
  if (ticketPart) {
    ticketToken = ticketPart.slice("ticket.".length);
    if (ticketToken.length === 0) return null;
  }

  return { version, identityToken, ticketToken };
}
