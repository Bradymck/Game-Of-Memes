import type { MatchState, PlayerId } from "../types/state";
import type { MatchEvent } from "../types/events";
import { updatePlayer } from "./zones";
import { getOpponentId } from "./predicates";
import { checkHeroDeaths } from "./deaths";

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
          attacksRemaining: card.frozen
            ? 0
            : card.keywords.includes("Windfury")
              ? 2
              : 1,
        })),
      },
    };
  });
}

/**
 * Frozen clears at the end of the frozen minion's controller's own turn
 * (real Hearthstone rule: a frozen character can't attack, and unfreezes
 * once its controller's turn ends without it having attacked).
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
        card.frozen ? { ...card, frozen: false } : card,
      ),
    },
  }));
}

/** Transitions mulligan -> main and starts turn 1 for the already-decided
 * `activePlayerId` (coin flip happened in createMatch). No draw here —
 * matches the reference engine: the first player never draws beyond their
 * starting hand on turn 1. */
export function beginMainPhase(state: MatchState): {
  state: MatchState;
  events: MatchEvent[];
} {
  const started = refreshForTurnStart(
    { ...state, phase: "main" },
    state.activePlayerId,
  );
  return {
    state: started,
    events: [
      {
        type: "TurnStarted",
        playerId: started.activePlayerId,
        turnNumber: started.turnNumber,
      },
    ],
  };
}

function drawOne(
  state: MatchState,
  playerId: PlayerId,
): { state: MatchState; events: MatchEvent[] } {
  const player = state.players[playerId]!;

  if (player.zones.deck.length === 0) {
    if (!state.ruleset.fatigueEnabled) {
      return { state, events: [] };
    }
    const fatigueCounter = player.fatigueCounter + 1;
    const nextState = updatePlayer(state, playerId, (p) => ({
      ...p,
      fatigueCounter,
      heroHealth: p.heroHealth - fatigueCounter,
    }));
    return {
      state: nextState,
      events: [
        {
          type: "FatigueDamage",
          playerId,
          amount: fatigueCounter,
          fatigueCounter,
        },
      ],
    };
  }

  const card = player.zones.deck[0]!;
  const rest = player.zones.deck.slice(1);

  if (player.zones.hand.length >= state.ruleset.handCap) {
    const nextState = updatePlayer(state, playerId, (p) => ({
      ...p,
      zones: {
        ...p.zones,
        deck: rest,
        graveyard: [...p.zones.graveyard, card],
      },
    }));
    return {
      state: nextState,
      events: [
        {
          type: "CardBurned",
          playerId,
          instanceId: card.instanceId,
          definitionId: card.definitionId,
        },
      ],
    };
  }

  const nextState = updatePlayer(state, playerId, (p) => ({
    ...p,
    zones: { ...p.zones, deck: rest, hand: [...p.zones.hand, card] },
  }));
  return {
    state: nextState,
    events: [
      {
        type: "CardDrawn",
        playerId,
        instanceId: card.instanceId,
        definitionId: card.definitionId,
      },
    ],
  };
}

/** EndTurn: clears the ending player's frozen minions, hands control to the
 * other player, refreshes them (mana/attacks), draws `drawPerTurn` cards
 * (fatigue/hand-cap aware), and checks for a fatigue-induced hero death. */
export function endTurn(
  state: MatchState,
  playerId: PlayerId,
): { state: MatchState; events: MatchEvent[] } {
  const events: MatchEvent[] = [];
  let nextState = clearFrozenAtTurnEnd(state, playerId);

  const nextPlayerId = getOpponentId(nextState, playerId);
  nextState = {
    ...nextState,
    activePlayerId: nextPlayerId,
    turnNumber: nextState.turnNumber + 1,
  };
  nextState = refreshForTurnStart(nextState, nextPlayerId);
  events.push({
    type: "TurnStarted",
    playerId: nextPlayerId,
    turnNumber: nextState.turnNumber,
  });

  for (let i = 0; i < nextState.ruleset.drawPerTurn; i++) {
    const drawResult = drawOne(nextState, nextPlayerId);
    nextState = drawResult.state;
    events.push(...drawResult.events);

    const deathCheck = checkHeroDeaths(nextState);
    nextState = deathCheck.state;
    events.push(...deathCheck.events);
    if (nextState.phase === "gameOver") break;
  }

  return { state: nextState, events };
}
