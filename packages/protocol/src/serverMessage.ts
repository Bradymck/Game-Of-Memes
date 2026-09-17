import { z } from "zod";
import type { EngineErrorCode } from "@gom/engine";
import { MatchEventSchema } from "./event";
import { PlayerViewSchema } from "./view";
import { PROTOCOL_VERSION } from "./version";
import type { AssignableTo, Expect } from "./typeAssert";

/**
 * Every code a `rejected` `ServerMessage` can carry: the engine's own
 * `EngineErrorCode` (an illegal-but-well-formed command — wrong turn,
 * insufficient mana, etc., verbatim from `ApplyCommandResult`'s `error.
 * code`) PLUS protocol/transport-level codes that never reach
 * `applyCommand` at all because `MatchRoom` rejects them first. Declared
 * as a superset (not mirrored 1:1 like `command.ts`/`event.ts`/`view.ts`)
 * because this vocabulary is protocol-owned, not engine-owned — the
 * engine has no notion of a stale `clientSeq` or a wrong-seat sender.
 * `_EngineErrorCodeIsSubset` below is the one-directional parity check
 * this file needs: every `EngineErrorCode` the engine can ever return
 * must be a valid `RejectedCode`, so `MatchRoom` can always forward an
 * engine rejection's `code` unchanged.
 */
export const RejectedCodeSchema = z.enum([
  // Engine (`EngineErrorCode`, `packages/engine/src/rules/predicates.ts`):
  "UNKNOWN_PLAYER",
  "MATCH_OVER",
  "WRONG_PHASE",
  "NOT_YOUR_TURN",
  "ALREADY_MULLIGANED",
  "INVALID_MULLIGAN_SELECTION",
  "CARD_NOT_IN_HAND",
  "UNKNOWN_CARD_DEFINITION",
  "UNSUPPORTED_CARD_TYPE",
  "INSUFFICIENT_MANA",
  "BOARD_FULL",
  "MISSING_TARGET",
  "ATTACKER_NOT_FOUND",
  "ATTACKER_CANNOT_ACT",
  "INVALID_TARGET",
  "TAUNT_ACTIVE",
  "UNKNOWN_COMMAND",
  // Protocol/transport-only (never produced by `applyCommand`):
  "PROTOCOL_VERSION_MISMATCH",
  "MALFORMED_MESSAGE",
  "WRONG_SEAT",
  "MATCH_NOT_FOUND",
]);

export type RejectedCode = z.infer<typeof RejectedCodeSchema>;

type _EngineErrorCodeIsSubset = Expect<
  AssignableTo<EngineErrorCode, RejectedCode>
>;

const EventsMessageSchema = z.object({
  type: z.literal("events"),
  v: z.literal(PROTOCOL_VERSION),
  serverSeq: z.number().int().nonnegative(),
  ackClientSeq: z.number().int().nonnegative().optional(),
  events: z.array(MatchEventSchema),
});

const ResyncMessageSchema = z.object({
  type: z.literal("resync"),
  v: z.literal(PROTOCOL_VERSION),
  serverSeq: z.number().int().nonnegative(),
  view: PlayerViewSchema,
});

const RejectedMessageSchema = z.object({
  type: z.literal("rejected"),
  v: z.literal(PROTOCOL_VERSION),
  clientSeq: z.number().int().nonnegative(),
  reason: z.string(),
  code: RejectedCodeSchema,
});

const ErrorMessageSchema = z.object({
  type: z.literal("error"),
  v: z.literal(PROTOCOL_VERSION),
  message: z.string(),
});

/**
 * Sent once, immediately after a WebSocket upgrade is accepted (fresh
 * connect or reconnect) — full state so the client never has to reason
 * about a partial event tail on its very first frame. `reconnectToken` is
 * freshly minted per `auth/ticket.ts`'s rotation rule (a new one on every
 * successful reconnect, single-use ticket already consumed) and replaces
 * whatever token the client held before.
 */
const WelcomeMessageSchema = z.object({
  type: z.literal("welcome"),
  v: z.literal(PROTOCOL_VERSION),
  serverSeq: z.number().int().nonnegative(),
  view: PlayerViewSchema,
  reconnectToken: z.string(),
});

export const ServerMessageSchema = z.discriminatedUnion("type", [
  EventsMessageSchema,
  ResyncMessageSchema,
  RejectedMessageSchema,
  ErrorMessageSchema,
  WelcomeMessageSchema,
]);

export type ServerMessage = z.infer<typeof ServerMessageSchema>;
export type EventsMessage = z.infer<typeof EventsMessageSchema>;
export type ResyncMessage = z.infer<typeof ResyncMessageSchema>;
export type RejectedMessage = z.infer<typeof RejectedMessageSchema>;
export type ErrorMessage = z.infer<typeof ErrorMessageSchema>;
export type WelcomeMessage = z.infer<typeof WelcomeMessageSchema>;

/**
 * A client may ask for the event tail since a given `serverSeq` instead of
 * a full `resync` — sent as this shape over the same WebSocket (not a
 * `ClientMessage`/`Command`, since it isn't a game action). `MatchRoom`
 * answers with an `events` message covering `(lastSeenSeq, currentSeq]`
 * read back from the `events` SQLite table, or a `resync` if the requested
 * tail is no longer available.
 */
export const SinceRequestSchema = z.object({
  type: z.literal("since"),
  v: z.literal(PROTOCOL_VERSION),
  lastSeenSeq: z.number().int().nonnegative(),
});

export type SinceRequest = z.infer<typeof SinceRequestSchema>;

/**
 * A client may instead ask for a full state resync (rather than an event
 * tail) — e.g. after a reconnect where it has no reliable `lastSeenSeq`,
 * or just to double-check its local state against the server's. Shares
 * the literal `"resync"` discriminant with `ServerMessage`'s `resync`
 * variant above by design (request in, matching-shaped answer out) — the
 * two are never confused in practice because one is only ever sent
 * client->server and the other only ever server->client.
 */
export const ResyncRequestSchema = z.object({
  type: z.literal("resync"),
  v: z.literal(PROTOCOL_VERSION),
});

export type ResyncRequest = z.infer<typeof ResyncRequestSchema>;
