import type { MatchState, PlayerId } from "../types/state";
import type { MatchEvent } from "../types/events";
import { isDead } from "./stats";
import { updatePlayer } from "./zones";

/**
 * Sweeps every player's board for dead minions (health <= 0), moves them to
 * the graveyard, and emits `MinionDied`. Iterates players via
 * `Object.keys(state.players)` (insertion order from `createMatch`) and each
 * board front-to-back, so output order is deterministic for a given state.
 *
 * *** STAGE 2 SEAM ***
 * This is where deathrattles get enqueued. When a minion dies here, stage 2
 * should look up its `CardDefinition.effects` for a `{ trigger: { kind:
 * "deathrattle" } }` binding and push the bound `EffectPrimitive` onto an
 * effect-resolution queue (with a `DeathrattleTriggered` event) before this
 * function returns — see the inline comment below at the push site. Stage 1
 * has no effect queue, so dead minions are simply moved to the graveyard
 * with no further processing.
 */
export function sweepDeaths(state: MatchState): {
  state: MatchState;
  events: MatchEvent[];
} {
  let nextState = state;
  const events: MatchEvent[] = [];

  for (const playerId of Object.keys(state.players)) {
    const player = state.players[playerId]!;
    const dead = player.zones.board.filter((c) => isDead(c));
    if (dead.length === 0) continue;

    nextState = updatePlayer(nextState, playerId, (p) => ({
      ...p,
      zones: {
        ...p.zones,
        board: p.zones.board.filter((c) => !isDead(c)),
        graveyard: [...p.zones.graveyard, ...dead],
      },
    }));

    for (const card of dead) {
      events.push({
        type: "MinionDied",
        playerId,
        instanceId: card.instanceId,
        definitionId: card.definitionId,
      });
      // STAGE 2 SEAM: look up card.definitionId's deathrattle binding(s) via
      // ctx.content and enqueue them here, emitting DeathrattleTriggered.
    }
  }

  return { state: nextState, events };
}

/**
 * Checks both heroes for death and ends the match if either (or both) are
 * at 0 or below. If both heroes would die from the same resolution, the
 * active player loses — documented per the plan's explicit tie-break rule.
 * In stage 1 this only happens if a state is constructed directly with both
 * heroes already at lethal (no in-engine mechanic damages both heroes in one
 * resolution), but the rule is implemented for when stage 2 effects can.
 */
export function checkHeroDeaths(state: MatchState): {
  state: MatchState;
  events: MatchEvent[];
} {
  if (state.phase === "gameOver") return { state, events: [] };

  const ids = Object.keys(state.players);
  const deadIds = ids.filter((id) => state.players[id]!.heroHealth <= 0);
  if (deadIds.length === 0) return { state, events: [] };

  let winnerId: PlayerId | null;
  if (deadIds.length === ids.length) {
    winnerId = ids.find((id) => id !== state.activePlayerId) ?? null;
  } else {
    winnerId = ids.find((id) => !deadIds.includes(id)) ?? null;
  }

  const nextState: MatchState = { ...state, phase: "gameOver", winnerId };
  return {
    state: nextState,
    events: [{ type: "MatchEnded", reason: "hero_death", winnerId }],
  };
}
