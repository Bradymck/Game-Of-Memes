import type { PlayerId } from "@gom/engine";

/**
 * `MatchRoom`'s three timer categories, per the plan: "Timers via ONE
 * alarm with an earliest-deadline record: turn timeout (75s), disconnect
 * grace (60s), and room expiry." All three share a single `ctx.storage`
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
 */
export const TURN_TIMEOUT_MS = 75_000;
export const DISCONNECT_GRACE_MS = 60_000;
export const ROOM_EXPIRY_MS = 2 * 60 * 60 * 1000; // 2 hours
export const MAX_CONSECUTIVE_TIMEOUTS = 3;

export interface MatchTimers {
  turnTimeoutAt: number | null;
  disconnectGraceAt: Record<PlayerId, number>;
  roomExpiryAt: number | null;
}

export function emptyTimers(): MatchTimers {
  return { turnTimeoutAt: null, disconnectGraceAt: {}, roomExpiryAt: null };
}

export type EarliestTimer =
  | { kind: "turnTimeout" }
  | { kind: "disconnectGrace"; playerId: PlayerId }
  | { kind: "roomExpiry" };

/** The soonest pending deadline across all three categories, or `null` if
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

  return best === null
    ? null
    : (best as { at: number; timer: EarliestTimer }).timer;
}

export function nextDeadline(timers: MatchTimers): number | null {
  const values = [
    timers.turnTimeoutAt,
    ...Object.values(timers.disconnectGraceAt),
    timers.roomExpiryAt,
  ].filter((v): v is number => v !== null);
  return values.length === 0 ? null : Math.min(...values);
}
