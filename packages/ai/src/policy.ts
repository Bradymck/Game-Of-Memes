import type { Command, PlayerView, Rng } from "@gom/engine";

/**
 * One decision, over one view of the match. `candidates` is always the
 * output of `buildCandidates(view)` (see `candidates.ts`) — every command
 * in it has already been proven legal via `isLegalFromView`, so a policy
 * never has to re-check legality itself, only choose.
 *
 * The caller (a local single-player match, or `packages/engine`'s
 * `sim/aiVsAi.ts` headless harness) loops: rebuild `view`, rebuild
 * `candidates`, call the policy, apply the returned command — repeating
 * until the policy returns an `EndTurn` command (or the match ends). A
 * policy therefore never has to track "have I finished my turn" itself; it
 * just answers "what's the single best thing to do right now" on each call.
 *
 * `rng` is intentionally a SEPARATE stream from the match's own internal
 * RNG (`MatchState.seed`/`rngCursor`, consumed only inside `applyCommand`).
 * AI decisions (which card to skip, which 50/50 to take) must never advance
 * or depend on the authoritative match RNG — that would make the AI's
 * "personality" bleed into replay-critical match state. Every difficulty
 * in `difficulties/*.ts` draws exclusively from this injected `rng`, never
 * from `Math.random` or the engine's own generator.
 */
export type AIPolicy = (
  view: PlayerView,
  candidates: Command[],
  rng: Rng,
) => Command;
