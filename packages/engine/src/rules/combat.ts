import { getEffectiveAttack } from "../effects/auras";
import type { EngineContext } from "../types/cards";
import type { TargetRef } from "../types/commands";
import type { MatchEvent } from "../types/events";
import type { MatchState, PlayerId } from "../types/state";
import type { QueuedEffect } from "../types/effects";
import { getOpponentId } from "./predicates";
import { sweepDeaths } from "./deaths";
import { updatePlayer } from "./zones";

/** Applies damage to a single minion, respecting Divine Shield (absorbs one
 * instance of damage entirely, then is consumed — no partial absorption).
 * Exported so `effects/resolveQueue.ts`'s `dealDamage` primitive reuses the
 * exact same rule instead of re-implementing it. */
export function applyDamageToMinion(
  state: MatchState,
  playerId: PlayerId,
  instanceId: string,
  amount: number,
): { state: MatchState; events: MatchEvent[] } {
  const player = state.players[playerId]!;
  const card = player.zones.board.find((c) => c.instanceId === instanceId);
  if (!card) return { state, events: [] };

  // Zero (or negative, defensively) damage is a no-op — it must not
  // consume Divine Shield. The shield check below is only reached, and
  // only ever fires, for damage that actually does something.
  if (amount <= 0) return { state, events: [] };

  if (card.divineShieldActive) {
    const nextState = updatePlayer(state, playerId, (p) => ({
      ...p,
      zones: {
        ...p.zones,
        board: p.zones.board.map((c) =>
          c.instanceId === instanceId ? { ...c, divineShieldActive: false } : c,
        ),
      },
    }));
    return {
      state: nextState,
      events: [
        {
          type: "DamageDealt",
          sourceInstanceId: null,
          targetInstanceId: instanceId,
          targetPlayerId: null,
          amount: 0,
          absorbedByDivineShield: true,
        },
      ],
    };
  }

  const nextState = updatePlayer(state, playerId, (p) => ({
    ...p,
    zones: {
      ...p.zones,
      board: p.zones.board.map((c) =>
        c.instanceId === instanceId
          ? { ...c, damageTaken: c.damageTaken + amount }
          : c,
      ),
    },
  }));
  return {
    state: nextState,
    events: [
      {
        type: "DamageDealt",
        sourceInstanceId: null,
        targetInstanceId: instanceId,
        targetPlayerId: null,
        amount,
      },
    ],
  };
}

/** Applies damage to a hero: armor absorbs first, remainder hits health.
 * Exported for the same reason as `applyDamageToMinion`. */
export function applyDamageToHero(
  state: MatchState,
  playerId: PlayerId,
  amount: number,
): { state: MatchState; events: MatchEvent[] } {
  const player = state.players[playerId]!;
  const armorAbsorbed = Math.min(player.heroArmor, amount);
  const remaining = amount - armorAbsorbed;
  const nextState = updatePlayer(state, playerId, (p) => ({
    ...p,
    heroArmor: p.heroArmor - armorAbsorbed,
    heroHealth: p.heroHealth - remaining,
  }));
  return {
    state: nextState,
    events: [
      {
        type: "DamageDealt",
        sourceInstanceId: null,
        targetInstanceId: null,
        targetPlayerId: playerId,
        amount,
      },
    ],
  };
}

/**
 * Resolves an Attack: mutual damage for minion-vs-minion, one-way for
 * minion-vs-hero. Attack power is read through `getEffectiveAttack` (base +
 * permanent buffs + live auras), not the stage-1 base-only getter, so an
 * aura-buffed attacker/defender fights at its real strength. Runs the death
 * sweep afterward and returns any deathrattles it triggered — resolving
 * those (and the hero-death check that follows) is the caller's job
 * (`engine.ts`), so this module never has to import `effects/resolveQueue.ts`.
 */
export function resolveAttack(
  state: MatchState,
  ctx: EngineContext,
  playerId: PlayerId,
  attackerInstanceId: string,
  target: TargetRef,
): { state: MatchState; events: MatchEvent[]; triggered: QueuedEffect[] } {
  const events: MatchEvent[] = [];
  const opponentId = getOpponentId(state, playerId);
  const attackPower = getEffectiveAttack(state, attackerInstanceId, ctx);

  events.push({ type: "AttackDeclared", playerId, attackerInstanceId, target });

  let nextState = updatePlayer(state, playerId, (p) => ({
    ...p,
    zones: {
      ...p.zones,
      board: p.zones.board.map((c) =>
        c.instanceId === attackerInstanceId
          ? {
              ...c,
              attacksRemaining: c.attacksRemaining - 1,
              canAttack: c.attacksRemaining - 1 > 0,
            }
          : c,
      ),
    },
  }));

  if (target.kind === "hero") {
    const dmg = applyDamageToHero(nextState, target.playerId, attackPower);
    nextState = dmg.state;
    events.push(...dmg.events);
  } else {
    const defenderPower = getEffectiveAttack(state, target.instanceId, ctx);

    const dmgToDefender = applyDamageToMinion(
      nextState,
      opponentId,
      target.instanceId,
      attackPower,
    );
    nextState = dmgToDefender.state;
    events.push(...dmgToDefender.events);

    const dmgToAttacker = applyDamageToMinion(
      nextState,
      playerId,
      attackerInstanceId,
      defenderPower,
    );
    nextState = dmgToAttacker.state;
    events.push(...dmgToAttacker.events);
  }

  const deaths = sweepDeaths(nextState, ctx);
  nextState = deaths.state;
  events.push(...deaths.events);

  return { state: nextState, events, triggered: deaths.triggered };
}
