import type { EngineContext } from "../types/cards";
import type { CardInstance, MatchState, PlayerId } from "../types/state";
import { resolveSelector } from "./selectors";

/**
 * Live aura recomputation. Aura contributions are NEVER stored on a
 * `CardInstance` — every place that needs a minion's real attack/health
 * (combat, the death sweep, and eventually stage 3's `view()`) must go
 * through these functions instead of `rules/stats.ts`'s base-only getters.
 *
 * Scope (stage 2): only `{ trigger: { kind: "aura" }, effect: { kind: "buff" } }`
 * bindings contribute. A keyword-granting or damage-dealing effect bound to
 * an `aura` trigger is inert — flagged in the stage-2 report as a scoped
 * limitation, not silently "half supported" keyword auras. Aura target
 * resolution is pure (no RNG, no mutation): `selector` may only meaningfully
 * be `self` or `allMinions`; anything else that would need RNG or
 * player-supplied input (`chosen`, `randomEnemyMinion`) resolves to no
 * targets here (see `resolveSelector`'s `rng`-omitted behavior).
 */

function findInstance(
  state: MatchState,
  instanceId: string,
): { card: CardInstance; ownerId: PlayerId } | undefined {
  for (const playerId of Object.keys(state.players)) {
    const player = state.players[playerId]!;
    const onBoard = player.zones.board.find((c) => c.instanceId === instanceId);
    if (onBoard) return { card: onBoard, ownerId: playerId };
    if (player.artifact?.instanceId === instanceId) {
      return { card: player.artifact, ownerId: playerId };
    }
  }
  return undefined;
}

interface AuraDelta {
  attack: number;
  health: number;
}

/** Sums every live aura's contribution to `instanceId`. Scans both players'
 * boards and artifact slots for non-silenced `aura` + `buff` bindings and
 * accumulates whichever ones resolve a target matching `instanceId`. */
function accumulateAuraDelta(
  state: MatchState,
  instanceId: string,
  ctx: EngineContext,
): AuraDelta {
  const delta: AuraDelta = { attack: 0, health: 0 };

  for (const playerId of Object.keys(state.players)) {
    const player = state.players[playerId]!;
    const sources = player.artifact
      ? [...player.zones.board, player.artifact]
      : player.zones.board;

    for (const source of sources) {
      if (source.silenced) continue;
      const def = ctx.content.get(source.definitionId);
      if (!def) continue;

      for (const binding of def.effects) {
        if (binding.trigger.kind !== "aura" || binding.effect.kind !== "buff")
          continue;

        const targets = resolveSelector(state, binding.effect.selector, {
          controllerId: playerId,
          sourceInstanceId: source.instanceId,
        });

        for (const target of targets) {
          if (target.kind === "minion" && target.instanceId === instanceId) {
            delta.attack += binding.effect.attack;
            delta.health += binding.effect.health;
          }
        }
      }
    }
  }

  return delta;
}

export interface EffectiveStats {
  attack: number;
  maxHealth: number;
  health: number;
}

/** Recomputes `instanceId`'s real attack/maxHealth/health from base stats +
 * permanent buffs + every live aura currently reaching it. Returns zeroed
 * stats for an unknown instance rather than throwing. */
export function getEffectiveStats(
  state: MatchState,
  instanceId: string,
  ctx: EngineContext,
): EffectiveStats {
  const found = findInstance(state, instanceId);
  if (!found) return { attack: 0, maxHealth: 0, health: 0 };
  const { card } = found;

  const delta = accumulateAuraDelta(state, instanceId, ctx);
  const attack = Math.max(
    0,
    card.baseAttack + card.permanentAttackBuff + delta.attack,
  );
  const maxHealth = card.baseHealth + card.permanentHealthBuff + delta.health;
  const health = maxHealth - card.damageTaken;

  return { attack, maxHealth, health };
}

export function getEffectiveAttack(
  state: MatchState,
  instanceId: string,
  ctx: EngineContext,
): number {
  return getEffectiveStats(state, instanceId, ctx).attack;
}

export function getEffectiveMaxHealth(
  state: MatchState,
  instanceId: string,
  ctx: EngineContext,
): number {
  return getEffectiveStats(state, instanceId, ctx).maxHealth;
}

export function getEffectiveHealth(
  state: MatchState,
  instanceId: string,
  ctx: EngineContext,
): number {
  return getEffectiveStats(state, instanceId, ctx).health;
}

export function isEffectivelyDead(
  state: MatchState,
  instanceId: string,
  ctx: EngineContext,
): boolean {
  return getEffectiveHealth(state, instanceId, ctx) <= 0;
}
