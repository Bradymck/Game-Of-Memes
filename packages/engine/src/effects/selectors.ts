import type { Rng } from "../rng";
import type { TargetRef } from "../types/commands";
import type { EffectPrimitive, TargetSelector } from "../types/effects";
import type { MatchState, PlayerId } from "../types/state";

/**
 * A `TargetSelector` resolved against a live `MatchState` into concrete
 * addressable targets. Distinct from `TargetRef` (which is what a *command*
 * carries) because a selector can resolve to zero, one, or many targets.
 */
export type ResolvedTarget =
  | { kind: "minion"; instanceId: string; ownerId: PlayerId }
  | { kind: "hero"; playerId: PlayerId };

export interface SelectorContext {
  controllerId: PlayerId;
  sourceInstanceId: string;
  chosenTarget?: TargetRef;
}

function otherPlayerId(
  state: MatchState,
  playerId: PlayerId,
): PlayerId | undefined {
  return Object.keys(state.players).find((id) => id !== playerId);
}

function findBoardMinion(
  state: MatchState,
  instanceId: string,
): { ownerId: PlayerId } | undefined {
  for (const playerId of Object.keys(state.players)) {
    if (
      state.players[playerId]!.zones.board.some(
        (c) => c.instanceId === instanceId,
      )
    ) {
      return { ownerId: playerId };
    }
  }
  return undefined;
}

/**
 * Resolves a `TargetSelector` into zero or more concrete targets. Never
 * throws — an unresolvable selector (missing chosen target, empty enemy
 * board, a `self` source that's already dead) simply resolves to `[]`, so
 * every effect primitive built on this degrades to a safe no-op instead of
 * crashing.
 *
 * `rng` is optional and only consulted for `randomEnemyMinion`. Callers
 * that must never touch RNG (`effects/auras.ts`'s pure aura recompute) omit
 * it, in which case `randomEnemyMinion` resolves to `[]` rather than
 * silently picking a fixed target.
 */
export function resolveSelector(
  state: MatchState,
  selector: TargetSelector,
  context: SelectorContext,
  rng?: Rng,
): ResolvedTarget[] {
  switch (selector.kind) {
    case "self": {
      const found = findBoardMinion(state, context.sourceInstanceId);
      if (!found) return [];
      return [
        {
          kind: "minion",
          instanceId: context.sourceInstanceId,
          ownerId: found.ownerId,
        },
      ];
    }
    case "chosen": {
      const target = context.chosenTarget;
      if (!target) return [];
      if (target.kind === "hero")
        return [{ kind: "hero", playerId: target.playerId }];
      const found = findBoardMinion(state, target.instanceId);
      if (!found) return [];
      return [
        {
          kind: "minion",
          instanceId: target.instanceId,
          ownerId: found.ownerId,
        },
      ];
    }
    case "allMinions": {
      const sideId =
        selector.side === "self"
          ? context.controllerId
          : otherPlayerId(state, context.controllerId);
      if (!sideId || !state.players[sideId]) return [];
      return state.players[sideId]!.zones.board.map((c) => ({
        kind: "minion" as const,
        instanceId: c.instanceId,
        ownerId: sideId,
      }));
    }
    case "randomEnemyMinion": {
      if (!rng) return [];
      const opponentId = otherPlayerId(state, context.controllerId);
      if (!opponentId) return [];
      const board = state.players[opponentId]!.zones.board;
      if (board.length === 0) return [];
      const pick = board[rng.nextInt(board.length)]!;
      return [
        { kind: "minion", instanceId: pick.instanceId, ownerId: opponentId },
      ];
    }
    case "heroSelf":
      return [{ kind: "hero", playerId: context.controllerId }];
    case "heroOpponent": {
      const opponentId = otherPlayerId(state, context.controllerId);
      if (!opponentId) return [];
      return [{ kind: "hero", playerId: opponentId }];
    }
    default: {
      const exhaustive: never = selector;
      return exhaustive;
    }
  }
}

/** True if any selector reachable in `effect`'s tree (through `sequence`) is
 * `{ kind: "chosen" }` — used by `rules/predicates.ts` to require and
 * validate a command's target before a battlecry with such a selector is
 * ever allowed to resolve. */
export function requiresChosenTarget(effect: EffectPrimitive): boolean {
  if (effect.kind === "sequence") {
    return effect.effects.some(requiresChosenTarget);
  }
  return "selector" in effect && effect.selector.kind === "chosen";
}

/** Existence check for a command-supplied `TargetRef`: a hero target is
 * valid iff that player exists; a minion target is valid iff it's currently
 * on some player's board (dead minions are swept immediately, so board
 * membership already implies "alive"). */
export function isValidEffectTarget(
  state: MatchState,
  target: TargetRef,
): boolean {
  if (target.kind === "hero") return Boolean(state.players[target.playerId]);
  return Boolean(findBoardMinion(state, target.instanceId));
}

/** Every legal `TargetRef` a player could currently choose for a `chosen`
 * selector: both heroes plus every minion on both boards. Used by
 * `engine.ts::legalCommands` to enumerate PlayCard variants for cards whose
 * battlecry requires a target. */
export function allPossibleTargets(state: MatchState): TargetRef[] {
  const refs: TargetRef[] = [];
  for (const playerId of Object.keys(state.players)) {
    refs.push({ kind: "hero", playerId });
  }
  for (const playerId of Object.keys(state.players)) {
    for (const card of state.players[playerId]!.zones.board) {
      refs.push({ kind: "minion", instanceId: card.instanceId });
    }
  }
  return refs;
}
