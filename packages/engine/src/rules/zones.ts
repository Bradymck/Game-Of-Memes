import type {
  CardInstance,
  MatchState,
  PlayerId,
  PlayerState,
  ZoneName,
} from "../types/state";

const ALL_ZONES: ZoneName[] = ["hand", "board", "deck", "graveyard", "secret"];

/** Structural copy — never mutates `state`. */
export function updatePlayer(
  state: MatchState,
  playerId: PlayerId,
  updater: (player: PlayerState) => PlayerState,
): MatchState {
  const player = state.players[playerId];
  if (!player) return state;
  return {
    ...state,
    players: {
      ...state.players,
      [playerId]: updater(player),
    },
  };
}

export interface FoundCard {
  playerId: PlayerId;
  zone: ZoneName;
  index: number;
  card: CardInstance;
}

/** Locates a card by instanceId across both players' zones. Used by test
 * fixtures / future protocol code; the hot paths in rules/* look cards up
 * directly since they already know which player+zone to expect. */
export function findCard(
  state: MatchState,
  instanceId: string,
): FoundCard | undefined {
  for (const playerId of Object.keys(state.players)) {
    const player = state.players[playerId]!;
    for (const zone of ALL_ZONES) {
      const index = player.zones[zone].findIndex(
        (c) => c.instanceId === instanceId,
      );
      if (index !== -1) {
        return { playerId, zone, index, card: player.zones[zone][index]! };
      }
    }
  }
  return undefined;
}
