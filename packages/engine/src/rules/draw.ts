import type { MatchEvent } from "../types/events";
import type { MatchState, PlayerId } from "../types/state";
import { updatePlayer } from "./zones";

/**
 * Draws one card for `playerId`: fatigue damage if the deck is empty
 * (ruleset-gated), hand-cap burn if the hand is full, otherwise a normal
 * draw. Lives on its own (not in `rules/turn.ts`) so both the per-turn draw
 * and the `draw` effect primitive (`effects/resolveQueue.ts`) can use it
 * without `rules/turn.ts` and `effects/` importing each other.
 */
export function drawOne(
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
