import type { EngineContext } from "../types/cards";
import type { MatchState, PlayerId } from "../types/state";
import type { MatchEvent } from "../types/events";
import type { Rng } from "../rng";
import { fisherYates } from "../rng";
import { updatePlayer } from "./zones";
import { beginMainPhase } from "./turn";

/**
 * Cards not kept go back into the deck, the deck is reshuffled, and the
 * player redraws the same number of cards to refill their hand. A player
 * with nothing to mulligan (keepInstanceIds === full hand) still sends the
 * command — it just redraws zero cards and flips `hasMulliganed`. Once both
 * players have mulliganed, transitions into the main phase.
 */
export function resolveMulligan(
  state: MatchState,
  playerId: PlayerId,
  keepInstanceIds: string[],
  rng: Rng,
  ctx: EngineContext,
): { state: MatchState; events: MatchEvent[] } {
  const player = state.players[playerId]!;
  const keepSet = new Set(keepInstanceIds);
  const kept = player.zones.hand.filter((c) => keepSet.has(c.instanceId));
  const mulliganed = player.zones.hand.filter(
    (c) => !keepSet.has(c.instanceId),
  );

  // Draw replacements from the deck as it stood BEFORE the mulliganed
  // cards go back in, then shuffle those discards into what's left —
  // never the other way around. Shuffling the discards in first (and
  // slicing the first N cards off the combined pile) could hand the same
  // card right back to the player who just threw it away, defeating the
  // point of mulliganing it.
  const redrawCount = mulliganed.length;
  const shuffledDeck = fisherYates(player.zones.deck, rng);
  const redrawn = shuffledDeck.slice(0, redrawCount);
  const remainingDeck = fisherYates(
    [...mulliganed, ...shuffledDeck.slice(redrawCount)],
    rng,
  );

  let nextState = updatePlayer(state, playerId, (p) => ({
    ...p,
    hasMulliganed: true,
    zones: {
      ...p.zones,
      hand: [...kept, ...redrawn],
      deck: remainingDeck,
    },
  }));

  const events: MatchEvent[] = redrawn.map((card) => ({
    type: "CardDrawn" as const,
    playerId,
    instanceId: card.instanceId,
    definitionId: card.definitionId,
  }));

  const allMulliganed = Object.values(nextState.players).every(
    (p) => p.hasMulliganed,
  );
  if (allMulliganed) {
    const started = beginMainPhase(nextState, ctx);
    nextState = started.state;
    events.push(...started.events);
  }

  return { state: nextState, events };
}
