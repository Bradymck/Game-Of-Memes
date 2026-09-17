"use client";

import { useEffect, useState } from "react";
import { formatDeadline } from "./countdown";

/** How often the displayed countdown re-formats against the local clock.
 * Purely cosmetic granularity for an `mm:ss` label — the actual deadline
 * is always the server's `deadlineAt`, never derived or extended here. */
const TICK_MS = 250;

/**
 * Thin `"use client"` wrapper around `formatDeadline` (`countdown.ts`) —
 * re-renders every `TICK_MS` while a deadline is active so the label
 * counts down, without ever computing the deadline itself (that's the
 * server's job; see `countdown.ts`'s own doc comment). Returns `null`
 * exactly when `formatDeadline` would (no deadline running).
 */
export function useCountdownLabel(
  deadlineAt: number | null | undefined,
): string | null {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (deadlineAt == null) return;
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, [deadlineAt]);

  if (deadlineAt == null) return null;
  return formatDeadline(deadlineAt, now);
}
