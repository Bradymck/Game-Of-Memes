/**
 * Pure turn-countdown formatting for `game-board.tsx`'s online mode. This
 * file has NO opinion about game rules — it only turns a server-issued
 * `deadlineAt` (ms epoch, `@gom/protocol`'s `serverMessage.ts`) plus a
 * clock reading into an `mm:ss` label. Nothing here ever ends a turn or
 * predicts one ending: that stays entirely server-side (`apps/match`'s
 * own alarm-driven `Timeout` command), per the plan's "rules never move
 * into the UI" hard rule — nothing in this module is even capable of
 * producing a `Command`.
 */

/** Formats a millisecond duration as `m:ss` (no leading zero on minutes,
 * always two digits on seconds), clamped to `0:00` for anything at or
 * past zero — never negative, never a bare unclamped countdown running
 * past the deadline. */
export function formatCountdownMs(remainingMs: number): string {
  const clampedMs = Math.max(0, remainingMs);
  const totalSeconds = Math.floor(clampedMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

/**
 * `formatCountdownMs(deadlineAt - now)`, or `null` when `deadlineAt` is
 * `null` (no turn/mulligan timer currently running — e.g. `gameOver`,
 * per `@gom/protocol`'s `serverMessage.ts` doc comment) — `game-board.tsx`
 * renders nothing for the countdown in that case rather than a stray
 * `"0:00"`.
 */
export function formatDeadline(
  deadlineAt: number | null,
  now: number,
): string | null {
  if (deadlineAt === null) return null;
  return formatCountdownMs(deadlineAt - now);
}
