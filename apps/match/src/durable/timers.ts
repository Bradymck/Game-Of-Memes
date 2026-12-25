import type { Phase, PlayerId } from "@gom/engine";

/**
 * `MatchRoom`'s four timer categories, per the plan: "Timers via ONE
 * alarm with an earliest-deadline record: turn timeout (75s), disconnect
 * grace (60s), and room expiry." All four share a single `ctx.storage`
 * alarm — `nextDeadline`/`earliestTimer` below pick whichever deadline is
 * soonest so `MatchRoom.scheduleNextAlarm()` only ever sets one.
 *
 * `roomExpiryAt` is this stage's own addition beyond what the plan's Lobby
 * section explicitly specs (that section only names Lobby's 10-minute
 * room-CODE expiry, a distinct concept — see `Lobby.ts`): a hard ceiling
 * on how long a `MatchRoom` instance may run before being force-ended, so
 * a truly abandoned match (both seats gone, no one ever reconnects past
 * their disconnect grace for some reason) can't hold Durable Object
 * resources forever. Documented here and in the stage report rather than
 * silently invented.
 *
 * `mulliganDeadlineAt` (finding 8): the mulligan phase previously had no
 * timer at all — a player who never mulligans (accidentally or on
 * purpose) stalled the match forever with no recourse. One deadline for
 * the WHOLE mulligan phase (not per-player): set the first time the match
 * enters `mulligan` (in `refreshTimersAfterStateChange`), cleared once the
 * phase moves on to `main`. On fire, `MatchRoom.handleMulliganTimeout`
 * synthesizes `Mulligan{keepInstanceIds: <that player's current hand>}`
 * (i.e. "keep everything") through `applyCommand` for every player who
 * still hasn't mulliganed.
 */
export const TURN_TIMEOUT_MS = 75_000;
export const DISCONNECT_GRACE_MS = 60_000;
export const ROOM_EXPIRY_MS = 2 * 60 * 60 * 1000; // 2 hours
export const MULLIGAN_TIMEOUT_MS = 45_000;
export const MAX_CONSECUTIVE_TIMEOUTS = 3;

/**
 * Phase 6: retry backoff for the Supabase persistence flush (see
 * `../persistence/supabaseWriter.ts` and `MatchRoom.attemptFlush`).
 * Doubles each attempt (1s, 2s, 4s, ... ) capped at `FLUSH_MAX_BACKOFF_MS`
 * — shares this file's single-alarm mechanism (`flushRetryAt` is just a
 * fifth timer category) rather than inventing a second scheduling path.
 */
export const FLUSH_BASE_BACKOFF_MS = 1_000;
export const FLUSH_MAX_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes

export interface MatchTimers {
  turnTimeoutAt: number | null;
  disconnectGraceAt: Record<PlayerId, number>;
  roomExpiryAt: number | null;
  mulliganDeadlineAt: number | null;
  /** Phase 6: set when a Supabase flush attempt fails, cleared on
   * success. `null` means "no flush pending or already flushed" — the
   * durable `flushStatus` KV entry (not this timer) is the actual
   * idempotency guard; this is only "when to try again". */
  flushRetryAt: number | null;
}

export function emptyTimers(): MatchTimers {
  return {
    turnTimeoutAt: null,
    disconnectGraceAt: {},
    roomExpiryAt: null,
    mulliganDeadlineAt: null,
    flushRetryAt: null,
  };
}

export type EarliestTimer =
  | { kind: "turnTimeout" }
  | { kind: "disconnectGrace"; playerId: PlayerId }
  | { kind: "roomExpiry" }
  | { kind: "mulliganTimeout" }
  | { kind: "flushRetry" };

/** The soonest pending deadline across all four categories, or `null` if
 * nothing is scheduled. Ties break arbitrarily (stable sort) — no two
 * categories are ever expected to land on the exact same millisecond in
 * practice, and if they do, handling one now and the other on the very
 * next `alarm()` firing (recomputed immediately after) is harmless. */
export function earliestTimer(timers: MatchTimers): EarliestTimer | null {
  let best: { at: number; timer: EarliestTimer } | null = null;

  const consider = (at: number | null, timer: EarliestTimer) => {
    if (at === null) return;
    if (best === null || at < best.at) best = { at, timer };
  };

  consider(timers.turnTimeoutAt, { kind: "turnTimeout" });
  for (const [playerId, at] of Object.entries(timers.disconnectGraceAt)) {
    consider(at, { kind: "disconnectGrace", playerId });
  }
  consider(timers.roomExpiryAt, { kind: "roomExpiry" });
  consider(timers.mulliganDeadlineAt, { kind: "mulliganTimeout" });
  consider(timers.flushRetryAt, { kind: "flushRetry" });

  return best === null
    ? null
    : (best as { at: number; timer: EarliestTimer }).timer;
}

export function nextDeadline(timers: MatchTimers): number | null {
  const values = [
    timers.turnTimeoutAt,
    ...Object.values(timers.disconnectGraceAt),
    timers.roomExpiryAt,
    timers.mulliganDeadlineAt,
    timers.flushRetryAt,
  ].filter((v): v is number => v !== null);
  return values.length === 0 ? null : Math.min(...values);
}

/**
 * Stage 4b1: the ONE deadline `@gom/protocol`'s `welcome`/`events`/
 * `resync` `deadlineAt` field carries — whichever of `turnTimeoutAt`
 * (`main`) or `mulliganDeadlineAt` (`mulligan`) applies to the CURRENT
 * phase, so a client can render a countdown for "the thing that's
 * actually running right now" without also reasoning about
 * `disconnectGraceAt`/`roomExpiryAt` (neither is a per-turn/mulligan
 * deadline a player needs to see — a disconnect grace is about the OTHER
 * seat's socket, and room expiry is a multi-hour abandonment backstop,
 * not something worth a UI countdown). `null` in `gameOver` (nothing left
 * to time out) and in the structurally-possible-but-transient window
 * before a phase's own deadline has been set yet.
 */
export function currentPhaseDeadline(
  phase: Phase,
  timers: MatchTimers,
): number | null {
  if (phase === "main") return timers.turnTimeoutAt;
  if (phase === "mulligan") return timers.mulliganDeadlineAt;
  return null;
}
