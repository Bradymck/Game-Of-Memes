import type { MatchState, PlayerId } from "../types/state";
import type { TargetRef } from "../types/commands";
import type { MatchEvent } from "../types/events";
import { getAttack } from "./stats";
import { getOpponentId } from "./predicates";
import { updatePlayer } from "./zones";
import { sweepDeaths, checkHeroDeaths } from "./deaths";

/** Applies damage to a single minion, respecting Divine Shield (absorbs one
 * instance of damage entirely, then is consumed — no partial absorption). */
function damageMinion(
  state: MatchState,
  playerId: PlayerId,
  instanceId: string,
  amount: number,
): { state: MatchState; events: MatchEvent[] } {
  const player = state.players[playerId]!;
  const card = player.zones.board.find((c) => c.instanceId === instanceId);
  if (!card) return { state, events: [] };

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

/** Applies damage to a hero: armor absorbs first (0 in stage 1 — nothing
 * grants armor yet — implemented now so stage 2 doesn't have to touch
 * combat again when something does), remainder hits health. */
function damageHero(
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
 * minion-vs-hero (the hero never deals counter-damage). Runs a death sweep
 * and a hero-death check afterward, in that order, so a minion that dies
 * from combat can't also somehow "deal" further damage, and a lethal hero
 * hit ends the match immediately.
 */
export function resolveAttack(
  state: MatchState,
  playerId: PlayerId,
  attackerInstanceId: string,
  target: TargetRef,
): { state: MatchState; events: MatchEvent[] } {
  const events: MatchEvent[] = [];
  const opponentId = getOpponentId(state, playerId);
  const attacker = state.players[playerId]!.zones.board.find(
    (c) => c.instanceId === attackerInstanceId,
  )!;
  const attackPower = getAttack(attacker);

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
    const dmg = damageHero(nextState, target.playerId, attackPower);
    nextState = dmg.state;
    events.push(...dmg.events);
  } else {
    const defender = state.players[opponentId]!.zones.board.find(
      (c) => c.instanceId === target.instanceId,
    )!;
    const defenderPower = getAttack(defender);

    const dmgToDefender = damageMinion(
      nextState,
      opponentId,
      target.instanceId,
      attackPower,
    );
    nextState = dmgToDefender.state;
    events.push(...dmgToDefender.events);

    const dmgToAttacker = damageMinion(
      nextState,
      playerId,
      attackerInstanceId,
      defenderPower,
    );
    nextState = dmgToAttacker.state;
    events.push(...dmgToAttacker.events);
  }

  const deaths = sweepDeaths(nextState);
  nextState = deaths.state;
  events.push(...deaths.events);

  const heroDeaths = checkHeroDeaths(nextState);
  nextState = heroDeaths.state;
  events.push(...heroDeaths.events);

  return { state: nextState, events };
}
