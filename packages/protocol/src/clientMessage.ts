import { z } from "zod";
import { CommandSchema } from "./command";
import { PROTOCOL_VERSION } from "./version";

/**
 * Envelope for every message a client sends over the match WebSocket.
 * `clientSeq` is a per-connection monotonic counter the client owns —
 * `MatchRoom` compares it against `seats.lastAppliedClientSeq` to decide
 * "already applied, ack without re-running `applyCommand`" vs. "new,
 * apply it" (see `apps/match/src/durable/MatchRoom.ts`). `matchId` is
 * carried on every frame (not just the initial connect) so a `MatchRoom`
 * that somehow received a message intended for a different match (should
 * never happen given the DO is looked up by `idFromName(matchId)`, but
 * cheap to check) can reject it outright instead of silently applying a
 * foreign command.
 */
export const ClientMessageSchema = z
  .object({
    v: z.literal(PROTOCOL_VERSION),
    clientSeq: z.number().int().nonnegative(),
    matchId: z.string(),
    command: CommandSchema,
  })
  .strict();

export type ClientMessage = z.infer<typeof ClientMessageSchema>;

/**
 * A client message whose `v` failed the literal check above. Used by
 * `MatchRoom`/tests to distinguish "not our protocol version" (reject with
 * `PROTOCOL_VERSION_MISMATCH`, tell the client to resync/reload) from any
 * other parse failure (`MALFORMED_MESSAGE`) — `ClientMessageSchema` itself
 * can only say "didn't parse", not why, once `v` is wrong every other
 * field's shape is irrelevant to the diagnosis.
 */
export const ClientMessageVersionOnlySchema = z.object({
  v: z.number(),
});
