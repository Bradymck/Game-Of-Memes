import type { Command, PlayerView } from "@gom/engine";
import type { AnimationSnapshot } from "./animationQueue";
import type { GameClientStatus, RejectionInfo } from "./gameClient";

/**
 * Stage 4b2: the shape `components/game-board.tsx` renders against,
 * implemented by BOTH `useLocalMatch.ts` (solo, AI opponent, driven by
 * `@gom/engine` running in-browser) and `useOnlineMatch.ts` (PVP over
 * `@gom/match`'s Worker). Neither hook needed to change its own return
 * type to satisfy this — both already returned every REQUIRED field below
 * under the same names (`view`/`authoritativeView`/`animation`/`submit`/
 * `legalCommands`; see each hook's own doc comment), so this file only
 * names the shared subset as its own type. `game-board.tsx` accepts a
 * `session: MatchSession` prop instead of calling either hook itself,
 * which is what makes it renderable from BOTH `app/page.tsx`'s local
 * `Match` component and `app/play/online/page.tsx`'s online screen
 * without a separate code path per source — exactly the plan's client
 * contract ("Holds `PlayerView` only... No optimistic state mutation").
 *
 * `code: string` (not either hook's own narrower rejection-code union) on
 * `MatchSessionSubmitResult.error` is deliberate: `useLocalMatch`'s
 * `EngineErrorCode | "ANIMATING"` and `useOnlineMatch`'s
 * `OnlineClientRejectionCode` are different unions, but both hooks'
 * result objects are still structurally assignable to this wider type
 * (a narrower string-literal union is assignable to `string`) — the board
 * only ever DISPLAYS a rejection's code/message, never branches its own
 * behavior on which specific code fired, so widening it here (rather than
 * inventing a third shared code union both hooks would have to adopt)
 * costs nothing and keeps each hook's own, more specific type intact for
 * its own callers/tests.
 */
export interface MatchSessionRejection {
  code: string;
  message: string;
  commandType: Command["type"];
}

export type MatchSessionSubmitResult =
  { ok: true } | { ok: false; error: MatchSessionRejection };

export interface MatchSession {
  /** The DISPLAYED (animation-lagged) view — `undefined` until the first
   * step (local: match creation; online: the first `welcome`) arrives.
   * `game-board.tsx` treats `view === undefined` (equivalently
   * `animation === undefined`) as "still loading" for either source —
   * see that file's own top-of-render guard, which replaces the old
   * separate `ready` boolean `useLocalMatch` used to expose (redundant
   * with `view`/`animation` both being defined at the exact same time in
   * practice; dropped here rather than carried into this shared shape). */
  view: PlayerView | undefined;
  /** The latest AUTHORITATIVE view — never animation-lagged. Affordances
   * (mulligan state, hand contents used to decide legality) read this,
   * never `view` — see `useLocalMatch.ts`/`useOnlineMatch.ts`'s own doc
   * comments for why. */
  authoritativeView: PlayerView | undefined;
  animation: AnimationSnapshot | undefined;
  submit: (command: Command) => MatchSessionSubmitResult;
  /** Every currently-legal command for THIS client's own seat — the
   * authoritative source for local play (`LocalMatch.getLegalCommands()`),
   * a `PlayerView`-derived PREDICTION for online play (`@gom/ai`'s
   * `buildCandidates`) — see `useOnlineMatch.ts`'s own doc comment on
   * that distinction. `lib/targeting.ts` already accepts either. */
  legalCommands: Command[];

  // --- Online-only extras (`undefined` for local play; `game-board.tsx`
  // treats their absence as "this is a local/solo match", per the plan's
  // "solo-only bits stay local-only" rule — see that file's `difficulty`/
  // `onPlayAgain` props, which key off the SAME distinction from the
  // other direction). ---

  /** The `GameClient`'s connection status — drives the board's connection
   * pill and the reconnecting/evicted overlays. */
  status?: GameClientStatus;
  /** The active phase's current turn/mulligan deadline (ms epoch, server
   * time), or `null` when none is running. `game-board.tsx` only ever
   * FORMATS this against the local clock for display (`lib/countdown.ts`)
   * — it never derives a rule (e.g. auto-ending a turn) from it; that stays
   * entirely server-side (`apps/match`'s own alarm-driven `Timeout`
   * command), per the plan's "rules never move into the UI" hard rule. */
  deadlineAt?: number | null;
  /** The most recent wire-level `rejected` message, or `null`. Distinct
   * from a `submit()` call's own synchronous rejection (see
   * `MatchSessionSubmitResult` above): this is a rejection the SERVER
   * produced asynchronously for a command the client believed was legal
   * when it sent it. */
  rejection?: RejectionInfo | null;
  /** Reserved, not populated by this stage's `useOnlineMatch` — no wire
   * message carries the OPPONENT's own live socket state yet (only this
   * client's own `status` above), and adding one is a `packages/protocol`
   * + `apps/match` change out of scope for this stage (see `STATE.md`'s
   * stage 4b2 section, "what stage 4c should verify by hand"). Left in
   * the shared shape so a future additive wire change has a place to plug
   * in without a second interface change; `game-board.tsx` never renders
   * anything keyed on this being `undefined` vs. `false` today. */
  opponentConnected?: boolean;
}
