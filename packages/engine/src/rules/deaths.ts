import { isEffectivelyDead } from "../effects/auras";
import { collectDeathrattleTriggeredEffects } from "../effects/triggers";
import type { EngineContext } from "../types/cards";
import type { QueuedEffect } from "../types/effects";
import type { MatchEvent } from "../types/events";
import type { CardInstance, MatchState, PlayerId } from "../types/state";
import { updatePlayer } from "./zones";

/**
 * Sweeps every player's board (by effective health, aura-aware) and
 * artifact slot (by `durabilityRemaining`) for anything that died, moves it
 * to the graveyard, emits `MinionDied`/`ArtifactDestroyed`, and collects its
 * deathrattle bindings as `QueuedEffect`s for the caller to resolve.
 *
 * Loops to a fixpoint: removing a dead minion can itself have been someone
 * else's aura source, dropping a THIRD minion's effective max health to or
 * below its damage taken (see `effects/auras.ts`) — so after any pass that
 * finds deaths, this re-scans before returning. Deathrattle *resolution*
 * (which can cause further deaths) is NOT done here — that would require
 * calling into `effects/resolveQueue.ts`, which itself calls this function,
 * so the caller (`engine.ts`, `rules/combat.ts`, `rules/turn.ts`) feeds the
 * returned `triggered` list into `effects/resolveQueue.ts::resolveEffects`,
 * which re-invokes this sweep after applying each deathrattle in turn.
 */
export function sweepDeaths(
  state: MatchState,
  ctx: EngineContext,
): { state: MatchState; events: MatchEvent[]; triggered: QueuedEffect[] } {
  let nextState = state;
  const events: MatchEvent[] = [];
  const triggered: QueuedEffect[] = [];

  for (;;) {
    const deadThisPass: {
      playerId: PlayerId;
      card: CardInstance;
      isArtifact: boolean;
    }[] = [];

    for (const playerId of Object.keys(nextState.players)) {
      const player = nextState.players[playerId]!;
      for (const card of player.zones.board) {
        if (isEffectivelyDead(nextState, card.instanceId, ctx)) {
          deadThisPass.push({ playerId, card, isArtifact: false });
        }
      }
      if (
        player.artifact &&
        player.artifact.durabilityRemaining !== null &&
        player.artifact.durabilityRemaining <= 0
      ) {
        deadThisPass.push({
          playerId,
          card: player.artifact,
          isArtifact: true,
        });
      }
    }

    if (deadThisPass.length === 0) break;

    for (const playerId of Object.keys(nextState.players)) {
      const deadBoardIds = new Set(
        deadThisPass
          .filter((d) => d.playerId === playerId && !d.isArtifact)
          .map((d) => d.card.instanceId),
      );
      const deadArtifact = deadThisPass.find(
        (d) => d.playerId === playerId && d.isArtifact,
      );

      if (deadBoardIds.size === 0 && !deadArtifact) continue;

      nextState = updatePlayer(nextState, playerId, (p) => {
        const survivors = p.zones.board.filter(
          (c) => !deadBoardIds.has(c.instanceId),
        );
        const deadBoardCards = p.zones.board.filter((c) =>
          deadBoardIds.has(c.instanceId),
        );
        const graveyard = [
          ...p.zones.graveyard,
          ...deadBoardCards,
          ...(deadArtifact ? [deadArtifact.card] : []),
        ];
        return {
          ...p,
          artifact: deadArtifact ? null : p.artifact,
          zones: { ...p.zones, board: survivors, graveyard },
        };
      });
    }

    for (const { playerId, card, isArtifact } of deadThisPass) {
      events.push(
        isArtifact
          ? {
              type: "ArtifactDestroyed",
              playerId,
              instanceId: card.instanceId,
              definitionId: card.definitionId,
            }
          : {
              type: "MinionDied",
              playerId,
              instanceId: card.instanceId,
              definitionId: card.definitionId,
            },
      );
      if (!isArtifact) {
        const rattles = collectDeathrattleTriggeredEffects(card, ctx);
        for (const rattle of rattles) {
          triggered.push(rattle);
          events.push({
            type: "DeathrattleTriggered",
            instanceId: card.instanceId,
            definitionId: card.definitionId,
          });
        }
      }
    }
  }

  return { state: nextState, events, triggered };
}

/**
 * Checks both heroes for death and ends the match if either (or both) are
 * at 0 or below. If both heroes would die from the same resolution, the
 * active player loses.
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
