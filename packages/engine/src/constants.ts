import type { Ruleset } from "./types/state";

/**
 * Ruleset is data, not code. Nothing else in the engine hardcodes these
 * numbers — every rule reads them off `MatchState.ruleset`.
 */
export const DEFAULT_RULESET: Ruleset = Object.freeze({
  startingHealth: 30,
  startingHandSize: 4,
  startingMana: 1,
  maxMana: 10,
  manaPerTurn: 1,
  drawPerTurn: 1,
  boardCap: 7,
  handCap: 10,
  deckSize: 30,
  mulliganEnabled: true,
  fatigueEnabled: true,
});
