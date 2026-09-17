import { z } from "zod";
import { PROTOCOL_VERSION } from "./version";

/**
 * Lobby REST shapes (`apps/match/src/index.ts`'s `POST /lobby`, `POST
 * /lobby/:code/join`, `GET /lobby/:code`, `POST /lobby/:code/ready`) and
 * the match ticket payload minted on both-ready. Room codes are 6
 * characters from an alphabet without `0/O/1/I/L` (ambiguous glyphs),
 * generated fresh here per stage 4b/4a's own `crypto.getRandomValues`
 * call — this schema only validates the *shape*, not the alphabet.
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

export const JoinLobbyRequestSchema = z.object({
  playerId: z.string().min(1),
  deck: z.array(z.string().min(1)),
});
export type JoinLobbyRequest = z.infer<typeof JoinLobbyRequestSchema>;

export const LobbyStatusSchema = z.enum([
  "waiting",
  "connected",
  "ready",
  "started",
  "expired",
]);
export type LobbyStatus = z.infer<typeof LobbyStatusSchema>;

export const LobbySeatSchema = z.object({
  playerId: z.string(),
  ready: z.boolean(),
  hasTicket: z.boolean(),
});
export type LobbySeat = z.infer<typeof LobbySeatSchema>;

export const LobbyStateResponseSchema = z.object({
  roomCode: RoomCodeSchema,
  status: LobbyStatusSchema,
  seats: z.array(LobbySeatSchema),
  matchId: z.string().optional(),
  /** The CALLING seat's own not-yet-consumed match ticket, present only
   * once `status === "started"` and only in the response to the `?
   * playerId=` that owns it — a poller's own next `GET /lobby/:code` is
   * how the seat that didn't happen to make the pair-completing `ready`
   * call learns its match started and gets a ticket for it (the plan's
   * "mint one match ticket per seat and return {matchId, ticket} to each
   * seat on their next poll"). Never the other seat's ticket. */
  ticket: z.string().optional(),
});
export type LobbyStateResponse = z.infer<typeof LobbyStateResponseSchema>;

export const ReadyRequestSchema = z.object({
  playerId: z.string().min(1),
});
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
});
export type MatchTicketPayload = z.infer<typeof MatchTicketPayloadSchema>;

export const ReadyResponseSchema = z.object({
  status: LobbyStatusSchema,
  matchId: z.string().optional(),
  ticket: z.string().optional(),
});
export type ReadyResponse = z.infer<typeof ReadyResponseSchema>;

/**
 * The `Sec-WebSocket-Protocol` value a client presents to `GET /match/:id/
 * ws`: `gom.v<PROTOCOL_VERSION>, ticket.<token>` for a fresh connect (the
 * single-use ticket minted by `POST /lobby/:code/ready`) or
 * `gom.v<PROTOCOL_VERSION>, reconnect.<token>` for a reconnect (the
 * rotating per-seat token `MatchRoom` issued in its last `welcome`
 * message). Encoded as a plain string on the wire (subprotocol headers
 * are comma-separated tokens, not JSON) — these helpers document/
 * validate the shape, nothing here is sent as JSON.
 */
export type WsCredentialKind = "ticket" | "reconnect";

export function formatWsSubprotocol(
  kind: WsCredentialKind,
  token: string,
): string {
  return `gom.v${PROTOCOL_VERSION}, ${kind}.${token}`;
}

export function parseWsSubprotocol(
  header: string | null,
): { version: number; kind: WsCredentialKind; token: string } | null {
  if (!header) return null;
  const parts = header.split(",").map((p) => p.trim());
  const versionPart = parts.find((p) => p.startsWith("gom.v"));
  const credentialPart = parts.find(
    (p) => p.startsWith("ticket.") || p.startsWith("reconnect."),
  );
  if (!versionPart || !credentialPart) return null;
  const version = Number.parseInt(versionPart.slice("gom.v".length), 10);
  const kind: WsCredentialKind = credentialPart.startsWith("ticket.")
    ? "ticket"
    : "reconnect";
  const token = credentialPart.slice(`${kind}.`.length);
  if (!Number.isFinite(version) || token.length === 0) return null;
  return { version, kind, token };
}
