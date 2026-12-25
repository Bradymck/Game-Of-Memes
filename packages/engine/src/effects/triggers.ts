import type { EngineContext } from "../types/cards";
import type { TargetRef } from "../types/commands";
import type {
  CardEffectBinding,
  QueuedEffect,
  TargetSelectorSide,
} from "../types/effects";
import type { CardInstance, MatchState, PlayerId } from "../types/state";

/** Every binding on `def` matching a simple (non-sided) trigger kind. */
function bindingsFor(
  effects: CardEffectBinding[],
  kind: "battlecry" | "deathrattle",
): CardEffectBinding[] {
  return effects.filter((b) => b.trigger.kind === kind);
}

/** Queues `card`'s battlecry bindings (Creature-on-play, or a Spell's
 * on-play effect — the plan uses `battlecry` as the Spell on-play trigger
 * too). `chosenTarget` is the PlayCard command's target, threaded to any
 * `chosen` selector inside the bindings. */
export function collectBattlecryTriggeredEffects(
  card: CardInstance,
  ctx: EngineContext,
  chosenTarget?: TargetRef,
): QueuedEffect[] {
  if (card.silenced) return [];
  const def = ctx.content.get(card.definitionId);
  if (!def) return [];
  return bindingsFor(def.effects, "battlecry").map((binding) => ({
    effect: binding.effect,
    sourceInstanceId: card.instanceId,
    controllerId: card.ownerId,
    chosenTarget,
  }));
}

/** Queues a single dead card's deathrattle bindings. Called from
 * `rules/deaths.ts::sweepDeaths` for every minion/artifact it moves to the
 * graveyard. A silenced card has no bindings left to fire. */
export function collectDeathrattleTriggeredEffects(
  card: CardInstance,
  ctx: EngineContext,
): QueuedEffect[] {
  if (card.silenced) return [];
  const def = ctx.content.get(card.definitionId);
  if (!def) return [];
  return bindingsFor(def.effects, "deathrattle").map((binding) => ({
    effect: binding.effect,
    sourceInstanceId: card.instanceId,
    controllerId: card.ownerId,
  }));
}

/**
 * Queues every `turnStart`/`turnEnd` binding that fires at this turn
 * boundary, across BOTH players: a binding with `side: "self"` fires when
 * its own controller is `referencePlayerId`; `side: "opponent"` fires when
 * its controller is the OTHER player (i.e. `referencePlayerId` is that
 * card's controller's opponent). Iterates players in `Object.keys` order
 * and each board front-to-back, then the artifact slot, for deterministic
 * output order.
 */
export function collectPhaseTriggeredEffects(
  state: MatchState,
  kind: "turnStart" | "turnEnd",
  referencePlayerId: PlayerId,
  ctx: EngineContext,
): QueuedEffect[] {
  const queued: QueuedEffect[] = [];

  for (const playerId of Object.keys(state.players)) {
    const player = state.players[playerId]!;
    const instances = player.artifact
      ? [...player.zones.board, player.artifact]
      : player.zones.board;

    for (const instance of instances) {
      if (instance.silenced) continue;
      const def = ctx.content.get(instance.definitionId);
      if (!def) continue;

      for (const binding of def.effects) {
        if (binding.trigger.kind !== kind) continue;
        const side: TargetSelectorSide = binding.trigger.side;
        const fires =
          side === "self"
            ? playerId === referencePlayerId
            : playerId !== referencePlayerId;
        if (!fires) continue;
        queued.push({
          effect: binding.effect,
          sourceInstanceId: instance.instanceId,
          controllerId: playerId,
        });
      }
    }
  }

  return queued;
}
