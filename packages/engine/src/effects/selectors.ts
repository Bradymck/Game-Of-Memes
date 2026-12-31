import type { Rng } from "../rng";
import type { TargetRef } from "../types/commands";
import type {
  CardEffectBinding,
  EffectPrimitive,
  TargetSelector,
} from "../types/effects";
import type { MatchState, PlayerId } from "../types/state";

/**
 * Which `TargetRef["kind"]` values a card's `chosen` battlecry target may
 * legally pick — `"any"` (heroes and minions, e.g. `dealDamage`/`heal`),
 * `"minion"` (minions only, e.g. `buff`/`freeze`/`destroy`/`silence`/
 * `grantKeyword`), or `"hero"`. Single source of truth shared by
 * `rules/predicates.ts`, `engine.ts`, `view.ts`, `isLegalFromView.ts`,
 * `@gom/protocol`, and `@gom/ai`.
 */
export type ChosenTargetScope = "any" | "minion" | "hero";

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

/** Collects every `TargetRef["kind"]` that `effect` can actually act on when
 * its selector is `{ kind: "chosen" }` — mirrors `resolveQueue.ts::applyPrimitive`
 * exhaustively so a new primitive cannot be added without declaring what
 * target kinds it affects. */
function chosenTargetKindsForEffect(
  effect: EffectPrimitive,
  acc: Set<TargetRef["kind"]>,
): void {
  switch (effect.kind) {
    case "dealDamage":
    case "heal":
      if (effect.selector.kind === "chosen") {
        acc.add("hero");
        acc.add("minion");
      }
      return;
    case "buff":
    case "destroy":
    case "silence":
    case "freeze":
    case "grantKeyword":
      if (effect.selector.kind === "chosen") {
        acc.add("minion");
      }
      return;
    case "draw":
    case "summon":
      return;
    case "sequence":
      for (const child of effect.effects) {
        chosenTargetKindsForEffect(child, acc);
      }
      return;
    default: {
      const exhaustive: never = effect;
      return exhaustive;
    }
  }
}

/** The `ChosenTargetScope` accepted by `bindings`'s `battlecry` effects, or
 * `null` when no battlecry binding uses a `{ kind: "chosen" }` selector. A
 * target kind is legal iff at least one chosen-target effect on the card can
 * act on it — e.g. `freeze` or `buff` alone yields `"minion"`, while a
 * sequence containing both `dealDamage(chosen)` and `freeze(chosen)` yields
 * `"any"` because `dealDamage` still acts on heroes. */
export function battlecryChosenTargetScope(
  bindings: readonly CardEffectBinding[],
): ChosenTargetScope | null {
  const kinds = new Set<TargetRef["kind"]>();
  for (const b of bindings) {
    if (b.trigger.kind === "battlecry") {
      chosenTargetKindsForEffect(b.effect, kinds);
    }
  }
  if (kinds.size === 0) return null;
  if (kinds.has("hero") && kinds.has("minion")) return "any";
  return kinds.has("hero") ? "hero" : "minion";
}

/** True iff `target.kind` is allowed by `scope`. */
export function targetMatchesScope(
  target: TargetRef,
  scope: ChosenTargetScope,
): boolean {
  return scope === "any" || target.kind === scope;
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

/** Existence and scope check for a command-supplied `TargetRef`: `target.kind`
 * must match `scope`, a hero target is valid iff that player exists, and a
 * minion target is valid iff it's currently on some player's board (dead
 * minions are swept immediately, so board membership already implies "alive"). */
export function isValidEffectTarget(
  state: MatchState,
  target: TargetRef,
  scope: ChosenTargetScope = "any",
): boolean {
  if (!targetMatchesScope(target, scope)) return false;
  if (target.kind === "hero") return Boolean(state.players[target.playerId]);
  return Boolean(findBoardMinion(state, target.instanceId));
}

/** Every legal `TargetRef` a player could currently choose for a `chosen`
 * selector with the given `scope`. Used by `engine.ts::legalCommands` to
 * enumerate PlayCard variants for cards whose battlecry requires a target. */
export function allPossibleTargets(
  state: MatchState,
  scope: ChosenTargetScope = "any",
): TargetRef[] {
  const refs: TargetRef[] = [];
  if (scope === "any" || scope === "hero") {
    for (const playerId of Object.keys(state.players)) {
      refs.push({ kind: "hero", playerId });
    }
  }
  if (scope === "any" || scope === "minion") {
    for (const playerId of Object.keys(state.players)) {
      for (const card of state.players[playerId]!.zones.board) {
        refs.push({ kind: "minion", instanceId: card.instanceId });
      }
    }
  }
  return refs;
}
