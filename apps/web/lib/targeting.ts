import { buildCandidates } from "@gom/ai";
import type {
  AttackCommand,
  PlayCardCommand,
  PlayerView,
  TargetRef,
} from "@gom/engine";

/**
 * Targeting-mode state machine shared by `game-board.tsx`: either the
 * player is choosing a target for a hand card's battlecry (`playCard`), or
 * for a declared attacker (`attack`), or nothing is pending (`null`).
 */
export type TargetingState =
  | { kind: "playCard"; instanceId: string }
  | { kind: "attack"; attackerInstanceId: string }
  | null;

export function targetsEqual(a: TargetRef, b: TargetRef): boolean {
  if (a.kind === "hero" && b.kind === "hero") return a.playerId === b.playerId;
  if (a.kind === "minion" && b.kind === "minion")
    return a.instanceId === b.instanceId;
  return false;
}

/**
 * Every legal target for the active targeting state, computed by reusing
 * `@gom/ai`'s `buildCandidates` — which itself only ever returns
 * `isLegalFromView`-approved commands — rather than re-deriving Taunt/
 * target-existence rules in the UI. This is the ONE place `apps/web`
 * decides "what can this specific pending play/attack legally hit".
 */
export function legalTargetsFor(
  view: PlayerView,
  state: TargetingState,
): TargetRef[] {
  if (!state) return [];
  const candidates = buildCandidates(view);
  if (state.kind === "playCard") {
    return candidates
      .filter(
        (c): c is PlayCardCommand =>
          c.type === "PlayCard" &&
          c.instanceId === state.instanceId &&
          !!c.target,
      )
      .map((c) => c.target!);
  }
  return candidates
    .filter(
      (c): c is AttackCommand =>
        c.type === "Attack" &&
        c.attackerInstanceId === state.attackerInstanceId,
    )
    .map((c) => c.target);
}

export function isLegalTarget(
  view: PlayerView,
  state: TargetingState,
  target: TargetRef,
): boolean {
  return legalTargetsFor(view, state).some((t) => targetsEqual(t, target));
}
