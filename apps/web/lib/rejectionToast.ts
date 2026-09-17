import { toast } from "sonner";

/**
 * The single place `apps/web` turns a rejected `submit()` (see
 * `useLocalMatch.ts`'s `UseLocalMatchSubmitResult`) into user-visible
 * feedback. Previously this was a `console.warn` in `game-board.tsx` —
 * invisible to an actual player, who'd just see nothing happen when a
 * click was rejected (stale affordance, a race with the AI's turn, etc.).
 * Extracted as its own tiny, non-React unit specifically so it's testable
 * in isolation: `GameBoard` itself can't be rendered in a unit test
 * without a `PrivyProvider` (`usePrivy()` throws without one), and this
 * repo's testing rules forbid touching the Privy flow in tests at all.
 */
export function showRejectionToast(error: {
  code: string;
  message: string;
}): void {
  toast.error(error.message, { description: error.code });
}
