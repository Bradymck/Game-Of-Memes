import { resolveEffects } from "../effects/resolveQueue";
import { collectPhaseTriggeredEffects } from "../effects/triggers";
import { attacksForFreshTurn } from "../effects/keywords";
import type { EngineContext } from "../types/cards";
import type { MatchEvent } from "../types/events";
import type { MatchState, PlayerId } from "../types/state";
import { drawOne } from "./draw";
import { checkHeroDeaths, sweepDeaths } from "./deaths";
import { getOpponentId } from "./predicates";
import { updatePlayer } from "./zones";

function playerCount(state: MatchState): number {
  return Object.keys(state.players).length;
}

/**
 * Refreshes the player whose turn is starting: mana growth (skipped on that
 * player's very first turn — `startingMana` already covers it), mana
 * refill, and attacksRemaining/canAttack reset on their board (this is also
 * where summoning sickness clears, since by definition it's now the
 * controller's next turn).
 */
function refreshForTurnStart(
  state: MatchState,
  playerId: PlayerId,
): MatchState {
  const isFirstTurnForPlayer = state.turnNumber <= playerCount(state);
  return updatePlayer(state, playerId, (player) => {
    const maxMana = isFirstTurnForPlayer
      ? player.maxMana
      : Math.min(
          state.ruleset.maxMana,
          player.maxMana + state.ruleset.manaPerTurn,
        );
    return {
      ...player,
      maxMana,
      mana: maxMana,
      zones: {
        ...player.zones,
        board: player.zones.board.map((card) => ({
          ...card,
          canAttack: !card.frozen,
          attacksRemaining: attacksForFreshTurn(card),
        })),
      },
    };
  });
}

/**
 * Frozen clears at the end of the frozen minion's controller's own turn
 * (real Hearthstone rule: a frozen character can't attack, and unfreezes
 * once its controller's turn ends without it having attacked) — but only
 * once it has survived through at least one full turn boundary.
 * `frozenOnTurn` records the turn the freeze was APPLIED on: if that's the
 * SAME turn that's now ending (`frozenOnTurn === state.turnNumber` — e.g.
 * an effect froze one of the active player's own minions during their own
 * turn), clearing it here would expire the freeze before it ever
 * restricted anything, since a Frozen character can't act on the very
 * turn it was frozen regardless. Only clear once `frozenOnTurn <
 * state.turnNumber`.
 */
function clearFrozenAtTurnEnd(
  state: MatchState,
  playerId: PlayerId,
): MatchState {
  return updatePlayer(state, playerId, (player) => ({
    ...player,
    zones: {
      ...player.zones,
      board: player.zones.board.map((card) =>
        card.frozen &&
        (card.frozenOnTurn === null || card.frozenOnTurn < state.turnNumber)
          ? { ...card, frozen: false, frozenOnTurn: null }
          : card,
      ),
    },
  }));
}

/** Engine-intrinsic Artifact upkeep: ticks the controller's equipped
 * Artifact down by 1 durability at the end of their own turn. This is not a
 * content-driven effect binding (no `Trigger` kind exists for it) — it's
 * the same kind of built-in mechanic a weapon's per-attack durability loss
 * would be. Destruction at 0 durability is handled by the death sweep the
 * caller runs immediately after this, not here. */
function tickArtifactDurability(
  state: MatchState,
  playerId: PlayerId,
): MatchState {
  const artifact = state.players[playerId]!.artifact;
  if (!artifact || artifact.durabilityRemaining === null) return state;
  return updatePlayer(state, playerId, (p) => ({
    ...p,
    artifact: {
      ...artifact,
      durabilityRemaining: artifact.durabilityRemaining! - 1,
    },
  }));
}

/** Transitions mulligan -> main and starts turn 1 for the already-decided
 * `activePlayerId` (coin flip happened in createMatch). No draw here —
 * matches the reference engine: the first player never draws beyond their
 * starting hand on turn 1. Turn-start triggers DO fire for turn 1, same as
 * any other turn start. */
export function beginMainPhase(
  state: MatchState,
  ctx: EngineContext,
): { state: MatchState; events: MatchEvent[] } {
  let nextState = refreshForTurnStart(
    { ...state, phase: "main" },
    state.activePlayerId,
  );
  const events: MatchEvent[] = [
    {
      type: "TurnStarted",
      playerId: nextState.activePlayerId,
      turnNumber: nextState.turnNumber,
    },
  ];

  const startTriggers = collectPhaseTriggeredEffects(
    nextState,
    "turnStart",
    nextState.activePlayerId,
    ctx,
  );
  if (startTriggers.length > 0) {
    const r = resolveEffects(nextState, startTriggers, ctx);
    nextState = r.state;
    events.push(...r.events);
  }

  return { state: nextState, events };
}

/**
 * EndTurn: resolves the ending player's turnEnd triggers, ticks their
 * Artifact's durability and sweeps for anything that dies from either,
 * clears their frozen minions, hands control to the other player, refreshes
 * them, resolves the new active player's turnStart triggers, then draws
 * `drawPerTurn` cards (fatigue/hand-cap aware). Stops immediately (drains
 * whatever hasn't run yet) the moment a hero dies at any step.
 */
export function endTurn(
  state: MatchState,
  playerId: PlayerId,
  ctx: EngineContext,
): { state: MatchState; events: MatchEvent[] } {
  const events: MatchEvent[] = [];
  let s = state;

  const endTriggers = collectPhaseTriggeredEffects(s, "turnEnd", playerId, ctx);
  if (endTriggers.length > 0) {
    const r = resolveEffects(s, endTriggers, ctx);
    s = r.state;
    events.push(...r.events);
    if (s.phase === "gameOver") return { state: s, events };
  }

  s = tickArtifactDurability(s, playerId);
  const sweep = sweepDeaths(s, ctx);
  s = sweep.state;
  events.push(...sweep.events);
  if (sweep.triggered.length > 0) {
    const r = resolveEffects(s, sweep.triggered, ctx);
    s = r.state;
    events.push(...r.events);
  }
  const heroCheckAfterUpkeep = checkHeroDeaths(s);
  s = heroCheckAfterUpkeep.state;
  events.push(...heroCheckAfterUpkeep.events);
  if (s.phase === "gameOver") return { state: s, events };

  s = clearFrozenAtTurnEnd(s, playerId);

  const nextPlayerId = getOpponentId(s, playerId);
  s = { ...s, activePlayerId: nextPlayerId, turnNumber: s.turnNumber + 1 };
  s = refreshForTurnStart(s, nextPlayerId);
  events.push({
    type: "TurnStarted",
    playerId: nextPlayerId,
    turnNumber: s.turnNumber,
  });

  const startTriggers = collectPhaseTriggeredEffects(
    s,
    "turnStart",
    nextPlayerId,
    ctx,
  );
  if (startTriggers.length > 0) {
    const r = resolveEffects(s, startTriggers, ctx);
    s = r.state;
    events.push(...r.events);
    if (s.phase === "gameOver") return { state: s, events };
  }

  for (let i = 0; i < s.ruleset.drawPerTurn; i++) {
    const drawResult = drawOne(s, nextPlayerId);
    s = drawResult.state;
    events.push(...drawResult.events);

    const deathCheck = checkHeroDeaths(s);
    s = deathCheck.state;
    events.push(...deathCheck.events);
    if (s.phase === "gameOver") break;
  }

  return { state: s, events };
}
