import type { EngineContext } from "../types/cards";
import type { MatchState, PlayerId } from "../types/state";
import type { TargetRef } from "../types/commands";
import { isDead } from "./stats";

export type EngineErrorCode =
  | "UNKNOWN_PLAYER"
  | "MATCH_OVER"
  | "WRONG_PHASE"
  | "NOT_YOUR_TURN"
  | "ALREADY_MULLIGANED"
  | "INVALID_MULLIGAN_SELECTION"
  | "CARD_NOT_IN_HAND"
  | "UNKNOWN_CARD_DEFINITION"
  | "UNSUPPORTED_CARD_TYPE"
  | "INSUFFICIENT_MANA"
  | "BOARD_FULL"
  | "ATTACKER_NOT_FOUND"
  | "ATTACKER_CANNOT_ACT"
  | "INVALID_TARGET"
  | "TAUNT_ACTIVE"
  | "UNKNOWN_COMMAND";

export type PredicateResult =
  { legal: true } | { legal: false; code: EngineErrorCode; message: string };

const OK: PredicateResult = { legal: true };

function fail(code: EngineErrorCode, message: string): PredicateResult {
  return { legal: false, code, message };
}

export function isMatchOver(state: MatchState): boolean {
  return state.phase === "gameOver";
}

export function playerExists(state: MatchState, playerId: PlayerId): boolean {
  return Object.prototype.hasOwnProperty.call(state.players, playerId);
}

/** Two-player only, per the plan's whole design (secrets zone, taunt-facing
 * a single opponent, etc.). Throws if `playerId` isn't in `state.players` or
 * there isn't exactly one other player — callers only reach this after a
 * `playerExists` check. */
export function getOpponentId(state: MatchState, playerId: PlayerId): PlayerId {
  const other = Object.keys(state.players).find((id) => id !== playerId);
  if (!other) {
    throw new Error(`getOpponentId: no opponent found for "${playerId}"`);
  }
  return other;
}

export function checkMulligan(
  state: MatchState,
  playerId: PlayerId,
  keepInstanceIds: string[],
): PredicateResult {
  if (!playerExists(state, playerId)) {
    return fail("UNKNOWN_PLAYER", `Unknown player "${playerId}"`);
  }
  if (isMatchOver(state)) return fail("MATCH_OVER", "Match already over");
  if (state.phase !== "mulligan") {
    return fail(
      "WRONG_PHASE",
      "Mulligan is only legal during the mulligan phase",
    );
  }
  const player = state.players[playerId]!;
  if (player.hasMulliganed) {
    return fail("ALREADY_MULLIGANED", `"${playerId}" has already mulliganed`);
  }
  const handIds = new Set(player.zones.hand.map((c) => c.instanceId));
  for (const id of keepInstanceIds) {
    if (!handIds.has(id)) {
      return fail(
        "INVALID_MULLIGAN_SELECTION",
        `"${id}" is not in "${playerId}"'s hand`,
      );
    }
  }
  return OK;
}

export function checkEndTurn(
  state: MatchState,
  playerId: PlayerId,
): PredicateResult {
  if (!playerExists(state, playerId)) {
    return fail("UNKNOWN_PLAYER", `Unknown player "${playerId}"`);
  }
  if (isMatchOver(state)) return fail("MATCH_OVER", "Match already over");
  if (state.phase !== "main") {
    return fail("WRONG_PHASE", "EndTurn is only legal during the main phase");
  }
  if (state.activePlayerId !== playerId) {
    return fail("NOT_YOUR_TURN", `It is not "${playerId}"'s turn`);
  }
  return OK;
}

export function checkConcede(
  state: MatchState,
  playerId: PlayerId,
): PredicateResult {
  if (!playerExists(state, playerId)) {
    return fail("UNKNOWN_PLAYER", `Unknown player "${playerId}"`);
  }
  if (isMatchOver(state)) return fail("MATCH_OVER", "Match already over");
  return OK;
}

export function checkPlayCreature(
  state: MatchState,
  ctx: EngineContext,
  playerId: PlayerId,
  instanceId: string,
): PredicateResult {
  if (!playerExists(state, playerId)) {
    return fail("UNKNOWN_PLAYER", `Unknown player "${playerId}"`);
  }
  if (isMatchOver(state)) return fail("MATCH_OVER", "Match already over");
  if (state.phase !== "main") {
    return fail("WRONG_PHASE", "PlayCard is only legal during the main phase");
  }
  if (state.activePlayerId !== playerId) {
    return fail("NOT_YOUR_TURN", `It is not "${playerId}"'s turn`);
  }
  const player = state.players[playerId]!;
  const card = player.zones.hand.find((c) => c.instanceId === instanceId);
  if (!card) {
    return fail(
      "CARD_NOT_IN_HAND",
      `"${instanceId}" is not in "${playerId}"'s hand`,
    );
  }
  const def = ctx.content.get(card.definitionId);
  if (!def) {
    return fail(
      "UNKNOWN_CARD_DEFINITION",
      `Unknown card definition "${card.definitionId}"`,
    );
  }
  if (def.type !== "Creature") {
    return fail(
      "UNSUPPORTED_CARD_TYPE",
      `"${def.type}" cards are not implemented yet (stage 1 is Creature-only)`,
    );
  }
  if (def.manaCost > player.mana) {
    return fail(
      "INSUFFICIENT_MANA",
      `"${instanceId}" costs ${def.manaCost}, "${playerId}" has ${player.mana}`,
    );
  }
  if (player.zones.board.length >= state.ruleset.boardCap) {
    return fail(
      "BOARD_FULL",
      `"${playerId}"'s board is at the ${state.ruleset.boardCap} cap`,
    );
  }
  return OK;
}

export function hasEnemyTaunt(state: MatchState, playerId: PlayerId): boolean {
  const opponentId = getOpponentId(state, playerId);
  const opponent = state.players[opponentId]!;
  return opponent.zones.board.some(
    (c) => c.keywords.includes("Taunt") && !isDead(c),
  );
}

/** All currently-legal attack targets for `playerId`, respecting Taunt. */
export function getLegalAttackTargets(
  state: MatchState,
  playerId: PlayerId,
): TargetRef[] {
  const opponentId = getOpponentId(state, playerId);
  const opponent = state.players[opponentId]!;
  const tauntMinions = opponent.zones.board.filter((c) =>
    c.keywords.includes("Taunt"),
  );
  if (tauntMinions.length > 0) {
    return tauntMinions.map((c) => ({
      kind: "minion" as const,
      instanceId: c.instanceId,
    }));
  }
  const targets: TargetRef[] = opponent.zones.board.map((c) => ({
    kind: "minion" as const,
    instanceId: c.instanceId,
  }));
  targets.push({ kind: "hero", playerId: opponentId });
  return targets;
}

export function checkAttack(
  state: MatchState,
  playerId: PlayerId,
  attackerInstanceId: string,
  target: TargetRef,
): PredicateResult {
  if (!playerExists(state, playerId)) {
    return fail("UNKNOWN_PLAYER", `Unknown player "${playerId}"`);
  }
  if (isMatchOver(state)) return fail("MATCH_OVER", "Match already over");
  if (state.phase !== "main") {
    return fail("WRONG_PHASE", "Attack is only legal during the main phase");
  }
  if (state.activePlayerId !== playerId) {
    return fail("NOT_YOUR_TURN", `It is not "${playerId}"'s turn`);
  }
  const player = state.players[playerId]!;
  const attacker = player.zones.board.find(
    (c) => c.instanceId === attackerInstanceId,
  );
  if (!attacker) {
    return fail(
      "ATTACKER_NOT_FOUND",
      `"${attackerInstanceId}" is not on "${playerId}"'s board`,
    );
  }
  if (
    attacker.frozen ||
    attacker.attacksRemaining <= 0 ||
    !attacker.canAttack
  ) {
    return fail(
      "ATTACKER_CANNOT_ACT",
      `"${attackerInstanceId}" cannot attack right now`,
    );
  }
  const opponentId = getOpponentId(state, playerId);
  if (target.kind === "hero") {
    if (target.playerId !== opponentId) {
      return fail("INVALID_TARGET", "Can only attack the opponent's hero");
    }
    if (hasEnemyTaunt(state, playerId)) {
      return fail("TAUNT_ACTIVE", "A Taunt minion must be attacked first");
    }
    return OK;
  }
  const opponent = state.players[opponentId]!;
  const targetCard = opponent.zones.board.find(
    (c) => c.instanceId === target.instanceId,
  );
  if (!targetCard) {
    return fail(
      "INVALID_TARGET",
      `"${target.instanceId}" is not on the opponent's board`,
    );
  }
  if (
    hasEnemyTaunt(state, playerId) &&
    !targetCard.keywords.includes("Taunt")
  ) {
    return fail("TAUNT_ACTIVE", "A Taunt minion must be attacked first");
  }
  return OK;
}
