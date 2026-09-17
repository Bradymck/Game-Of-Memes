import type { Keyword } from "./cards";

export type PlayerId = string;

export type ZoneName = "deck" | "hand" | "board" | "graveyard" | "secret";

export type Phase = "mulligan" | "main" | "gameOver";

/**
 * A specific copy of a card design living in a match. `instanceId` and
 * `ownerId` aren't in the plan's abbreviated field list but are required to
 * make commands (`PlayCard{instanceId}`, `Attack{attackerInstanceId}`)
 * addressable and to know whose zone a card belongs to — both necessary,
 * neither optional.
 *
 * `health` is intentionally NOT a stored field: it is always
 * `baseHealth + permanentHealthBuff - damageTaken`, computed by
 * `rules/stats.ts::getHealth`. Storing it would let it drift out of sync
 * with buffs/damage.
 */
export interface CardInstance {
  instanceId: string;
  definitionId: string;
  ownerId: PlayerId;
  baseAttack: number;
  baseHealth: number;
  damageTaken: number;
  permanentAttackBuff: number;
  permanentHealthBuff: number;
  keywords: Keyword[];
  /** Attacks left this turn. 0 outside combat/before a minion can act. */
  attacksRemaining: number;
  /** Gate for summoning sickness / frozen; kept alongside `attacksRemaining`
   * (Windfury) rather than derived, per the plan's explicit field list. */
  canAttack: boolean;
  divineShieldActive: boolean;
  frozen: boolean;
  silenced: boolean;
}

export interface PlayerZones {
  deck: CardInstance[];
  hand: CardInstance[];
  board: CardInstance[];
  graveyard: CardInstance[];
  secret: CardInstance[];
}

export interface PlayerState {
  /** Redundant with the `players` record key, kept so a `PlayerState` is
   * self-describing when passed around on its own. */
  id: PlayerId;
  zones: PlayerZones;
  /** One Artifact slot. Always null in stage 1 (Artifacts aren't playable
   * yet), present for shape completeness. */
  artifact: CardInstance | null;
  heroHealth: number;
  heroArmor: number;
  mana: number;
  maxMana: number;
  fatigueCounter: number;
  hasMulliganed: boolean;
}

/** Data, not code — balance ships as a content version, never an app
 * deploy. Nothing in the engine hardcodes these numbers. */
export interface Ruleset {
  startingHealth: number;
  startingHandSize: number;
  startingMana: number;
  maxMana: number;
  manaPerTurn: number;
  drawPerTurn: number;
  boardCap: number;
  handCap: number;
  deckSize: number;
  mulliganEnabled: boolean;
  fatigueEnabled: boolean;
}

/**
 * The entire authoritative state of a match. Deliberately has NO wall-clock
 * field — nothing in the engine reads real time. RNG state is just
 * `seed` + `rngCursor`, so `commands.reduce(applyCommand, createMatch(...))`
 * is a pure fold.
 */
export interface MatchState {
  matchId: string;
  ruleset: Ruleset;
  contentVersion: string;
  seed: string;
  rngCursor: number;
  phase: Phase;
  turnNumber: number;
  activePlayerId: PlayerId;
  players: Record<PlayerId, PlayerState>;
  winnerId: PlayerId | null;
}
