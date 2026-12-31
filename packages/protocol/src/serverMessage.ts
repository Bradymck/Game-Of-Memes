import { z } from "zod";
import type { EngineErrorCode } from "@gom/engine";
import { CardDefinitionSchema } from "@gom/content";
import { MatchEventSchema } from "./event";
import { PlayerViewSchema } from "./view";
import { PROTOCOL_VERSION } from "./version";
import type { AssignableTo, Expect, MutuallyAssignable } from "./typeAssert";

/**
 * Every code a `rejected` `ServerMessage` can carry: the engine's own
 * `EngineErrorCode` (an illegal-but-well-formed command — wrong turn,
 * insufficient mana, etc., verbatim from `ApplyCommandResult`'s `error.
 * code`) PLUS protocol/transport-level codes that never reach
 * `applyCommand` at all because `MatchRoom` rejects them first.
 *
 * `STALE_SEQ`/`FUTURE_SEQ` (finding 12): `MatchRoom` requires
 * `clientSeq === lastAppliedClientSeq + 1` to apply a command — anything
 * less is a stale replay, anything greater skips ahead of an unacked
 * command and would otherwise permanently desync "already applied"
 * bookkeeping (a client that jumps its `clientSeq` ahead used to lock its
 * own seat: every later, correctly-numbered command looked "stale"
 * forever). `RATE_LIMITED`/`FRAME_TOO_LARGE` (finding 6): the per-seat
 * token bucket and the 16 KB frame cap inside `MatchRoom`.
 * `SERVER_ONLY_COMMAND` (finding 4): a client tried to send `Timeout`/
 * `Abort` directly.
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
  "STALE_SEQ",
  "FUTURE_SEQ",
  "RATE_LIMITED",
  "FRAME_TOO_LARGE",
  "SERVER_ONLY_COMMAND",
]);

export type RejectedCode = z.infer<typeof RejectedCodeSchema>;

/** Every `RejectedCode` member that is NOT one of the engine's own
 * `EngineErrorCode`s — i.e. the "protocol/transport-only" half of the
 * comment above, written out as a literal type instead of left implicit.
 * Kept in exact sync with the enum above by the `_RejectedCodeIsExactly...`
 * check below: adding a new protocol-only code to the enum without adding
 * it here (or vice versa) fails `tsc`. */
type ProtocolOnlyRejectedCode =
  | "PROTOCOL_VERSION_MISMATCH"
  | "MALFORMED_MESSAGE"
  | "WRONG_SEAT"
  | "MATCH_NOT_FOUND"
  | "STALE_SEQ"
  | "FUTURE_SEQ"
  | "RATE_LIMITED"
  | "FRAME_TOO_LARGE"
  | "SERVER_ONLY_COMMAND";

/** One-directional half (finding 14's starting point, kept): every
 * `EngineErrorCode` the engine can ever return must be a valid
 * `RejectedCode`, so `MatchRoom` can always forward an engine rejection's
 * `code` unchanged. */
type _EngineErrorCodeIsSubset = Expect<
  AssignableTo<EngineErrorCode, RejectedCode>
>;

/**
 * The other half (finding 14: "make RejectedCode parity bidirectional").
 * `_EngineErrorCodeIsSubset` alone only catches "the engine grew a code
 * this schema doesn't know about" — it says nothing about `RejectedCode`
 * carrying an orphaned entry (a protocol-only code the enum lists but no
 * caller ever actually returns, or a stale duplicate of an engine code
 * typed by hand instead of reusing `EngineErrorCode`). Asserting
 * `RejectedCode` is *exactly* `EngineErrorCode | ProtocolOnlyRejectedCode`
 * (mutually assignable, not just one-way) closes that gap: it fails `tsc`
 * if the enum ever drifts from this reconstruction in EITHER direction.
 */
type _RejectedCodeIsExactlyEngineCodesPlusProtocolOnly = Expect<
  MutuallyAssignable<RejectedCode, EngineErrorCode | ProtocolOnlyRejectedCode>
>;

/** Residual 6: `-1` is a legal `serverSeq` (mirroring `SinceRequestSchema.
 * lastSeenSeq`'s own `-1` sentinel below) — "no events exist yet" — so a
 * caller that clamped it to `0` before sending could never be told apart
 * from "one event exists, at serverSeq 0". `MatchRoom` never clamps this
 * anymore (see its `highWaterMark`/`atomicWrite` doc comments); the wire
 * schema has to actually allow the value it now sends. */
/**
 * Stage 4b1 addition (additive only — see `apps/match/src/durable/
 * timers.ts::currentPhaseDeadline`): the wall-clock deadline (ms epoch)
 * for whatever timer is currently live for the ACTIVE phase — `main`'s
 * turn timeout or `mulligan`'s mulligan deadline — so a client can render
 * a countdown without guessing at server-side timer state. `null` when no
 * such timer is running (`gameOver`, or a `main`/`mulligan` moment this
 * DO hasn't scheduled one for yet). Not a hidden-info leak: both seats'
 * clients already know whose turn/phase this is, and the deadline itself
 * is a shared, non-secret fact about the match clock, not either player's
 * hand/deck. `.optional()` so this schema stays backward-compatible with
 * every fixture/test written before this field existed — a message that
 * omits it round-trips exactly as it did before; `MatchRoom` always sends
 * a real `number | null` in practice (see its `welcome`/`events`/`resync`
 * construction sites).
 */
const deadlineAtField = z.number().int().nullable().optional();

/**
 * Phase 2c: server-DERIVED `CardDefinition`s for any PENDING id either
 * seat's deck references — populated only by `Lobby.ts`'s
 * `resolvePending.ts` verification at ready-time (never empty-vs-absent
 * distinguishing anything meaningful; both mean "no pending cards in this
 * match"). Sent in `welcome`/`resync` so BOTH clients can render a
 * pending card's real name/art/stats even when it's the OTHER seat's
 * card and their own wallet never saw it via `/api/collection` — see
 * `apps/match/src/content/resolvePending.ts`'s header comment for the
 * full verification contract. Keyed by `definitionId`; `.optional()`
 * (additive) so a fixture/test written before this field existed still
 * round-trips as `undefined` (never present-but-empty by convention
 * either — a real `MatchRoom` sends this only when its own match meta
 * actually has at least one derived definition).
 */
const derivedDefinitionsField = z
  .record(z.string(), CardDefinitionSchema)
  .optional();

const EventsMessageSchema = z
  .object({
    type: z.literal("events"),
    v: z.literal(PROTOCOL_VERSION),
    serverSeq: z.number().int().min(-1),
    ackClientSeq: z.number().int().nonnegative().optional(),
    events: z.array(MatchEventSchema),
    deadlineAt: deadlineAtField,
  })
  .strict();

const ResyncMessageSchema = z
  .object({
    type: z.literal("resync"),
    v: z.literal(PROTOCOL_VERSION),
    serverSeq: z.number().int().min(-1),
    view: PlayerViewSchema,
    deadlineAt: deadlineAtField,
    definitions: derivedDefinitionsField,
  })
  .strict();

const RejectedMessageSchema = z
  .object({
    type: z.literal("rejected"),
    v: z.literal(PROTOCOL_VERSION),
    // Residual 5: several protocol/transport-level codes (`FRAME_TOO_
    // LARGE`, `MALFORMED_MESSAGE`, `PROTOCOL_VERSION_MISMATCH`,
    // `MATCH_NOT_FOUND`) can fire before `MatchRoom` has a validated
    // `ClientMessage` to read a real `clientSeq` off of — an oversized or
    // unparseable frame, or one addressed to the wrong protocol version,
    // never reaches the point where `clientSeq` is known. `clientSeq` is
    // optional for exactly those cases; every other `RejectedCode` still
    // carries the real one.
    clientSeq: z.number().int().nonnegative().optional(),
    reason: z.string(),
    code: RejectedCodeSchema,
  })
  .strict();

/**
 * A distinct shape from `rejected` (finding 12): a duplicate/already-
 * applied `clientSeq` is NOT an error — the command already succeeded once
 * and this is a harmless retry ack — so it gets its own discriminant
 * instead of overloading `rejected`'s "something was wrong" semantics (or
 * silently reusing `events` with an empty array, which is what `MatchRoom`
 * used to do, ambiguous with "nothing happened yet"). Sent ONLY to the
 * retrying sender, never broadcast (finding 12's other half).
 */
const DuplicateMessageSchema = z
  .object({
    type: z.literal("duplicate"),
    v: z.literal(PROTOCOL_VERSION),
    clientSeq: z.number().int().nonnegative(),
  })
  .strict();

const ErrorMessageSchema = z
  .object({
    type: z.literal("error"),
    v: z.literal(PROTOCOL_VERSION),
    message: z.string(),
  })
  .strict();

/**
 * Sent once, immediately after a WebSocket upgrade is accepted (fresh
 * connect or reconnect) — full state so the client never has to reason
 * about a partial event tail on its very first frame. No longer carries a
 * rotating reconnect token (finding 3: dropped entirely — a leaked one was
 * a permanent, bearer-only seat takeover with no recovery). Reconnecting
 * now re-presents the same identity token used everywhere else
 * (`@gom/protocol`'s `auth/identity.ts`); `MatchRoom` checks it names this
 * seat's own player, so there is nothing left here to rotate or leak.
 *
 * Stage 4b1 additions (both additive/optional, same reasoning as
 * `EventsMessageSchema.deadlineAt` above): `deadlineAt` (the active
 * phase's current turn/mulligan deadline), and `lastAppliedClientSeq` —
 * the seat's own last-applied `clientSeq` as `MatchRoom` currently has it
 * recorded, so a client (fresh connect: always `-1`; reconnect: whatever
 * this seat last got a command applied at) knows the exact next value to
 * send (`lastAppliedClientSeq + 1`) without guessing or replaying a stale
 * one into a `STALE_SEQ`/`FUTURE_SEQ` rejection.
 */
const WelcomeMessageSchema = z
  .object({
    type: z.literal("welcome"),
    v: z.literal(PROTOCOL_VERSION),
    serverSeq: z.number().int().min(-1),
    view: PlayerViewSchema,
    deadlineAt: deadlineAtField,
    lastAppliedClientSeq: z.number().int().min(-1).optional(),
    definitions: derivedDefinitionsField,
  })
  .strict();

export const ServerMessageSchema = z.discriminatedUnion("type", [
  EventsMessageSchema,
  ResyncMessageSchema,
  RejectedMessageSchema,
  DuplicateMessageSchema,
  ErrorMessageSchema,
  WelcomeMessageSchema,
]);

export type ServerMessage = z.infer<typeof ServerMessageSchema>;
export type EventsMessage = z.infer<typeof EventsMessageSchema>;
export type ResyncMessage = z.infer<typeof ResyncMessageSchema>;
export type RejectedMessage = z.infer<typeof RejectedMessageSchema>;
export type DuplicateMessage = z.infer<typeof DuplicateMessageSchema>;
export type ErrorMessage = z.infer<typeof ErrorMessageSchema>;
export type WelcomeMessage = z.infer<typeof WelcomeMessageSchema>;

/**
 * A client may ask for the event tail since a given `serverSeq` instead of
 * a full `resync` — sent as this shape over the same WebSocket (not a
 * `ClientMessage`/`Command`, since it isn't a game action). `MatchRoom`
 * answers with an `events` message covering `(lastSeenSeq, currentSeq]`
 * read back from the `events` SQLite table, or a `resync` if the requested
 * tail is no longer available.
 *
 * `lastSeenSeq` allows `-1` (finding 13's "exact `since` semantics"): `-1`
 * is the sentinel for "I have seen nothing yet" (a fresh client, before
 * any `welcome`), and `MatchRoom`'s tail query is a strict `serverSeq >
 * lastSeenSeq` — with `lastSeenSeq` restricted to non-negative, a client
 * that had truly seen nothing had no legal value to ask for the very
 * first event (`serverSeq === 0`) with: passing `0` would (incorrectly)
 * skip it. `.strict()` (finding 14): an inbound, client-authored shape.
 */
export const SinceRequestSchema = z
  .object({
    type: z.literal("since"),
    v: z.literal(PROTOCOL_VERSION),
    lastSeenSeq: z.number().int().min(-1),
  })
  .strict();

export type SinceRequest = z.infer<typeof SinceRequestSchema>;

/**
 * A client may instead ask for a full state resync (rather than an event
 * tail) — e.g. after a reconnect where it has no reliable `lastSeenSeq`,
 * or just to double-check its local state against the server's. Shares
 * the literal `"resync"` discriminant with `ServerMessage`'s `resync`
 * variant above by design (request in, matching-shaped answer out) — the
 * two are never confused in practice because one is only ever sent
 * client->server and the other only ever server->client. `.strict()`
 * (finding 14): an inbound, client-authored shape.
 */
export const ResyncRequestSchema = z
  .object({
    type: z.literal("resync"),
    v: z.literal(PROTOCOL_VERSION),
  })
  .strict();

export type ResyncRequest = z.infer<typeof ResyncRequestSchema>;
