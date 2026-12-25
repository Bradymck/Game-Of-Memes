import { hasKeyword } from "../effects/keywords";
import {
  isValidEffectTarget,
  requiresChosenTarget,
} from "../effects/selectors";
import { getEffectiveAttack, isEffectivelyDead } from "../effects/auras";
import type { EngineContext } from "../types/cards";
import type { MatchState, PlayerId } from "../types/state";
import type { TargetRef } from "../types/commands";
import type { CardEffectBinding } from "../types/effects";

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
  | "MISSING_TARGET"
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

/**
 * Same shape as `checkConcede` (a `Timeout` is a concede-by-timeout — see
 * `types/commands.ts::TimeoutCommand`), kept as its own named predicate
 * rather than a shared call so a reader of `applyCommand`'s `Timeout`
 * branch doesn't have to cross-reference "Concede's rules" to know what
 * governs it, and so the two can diverge later without an implicit
 * coupling.
 */
export function checkTimeout(
  state: MatchState,
  playerId: PlayerId,
): PredicateResult {
  if (!playerExists(state, playerId)) {
    return fail("UNKNOWN_PLAYER", `Unknown player "${playerId}"`);
  }
  if (isMatchOver(state)) return fail("MATCH_OVER", "Match already over");
  return OK;
}

/** `Abort` has no `playerId` (it blames no one) — the only precondition is
 * that the match isn't already over. */
export function checkAbort(state: MatchState): PredicateResult {
  if (isMatchOver(state)) return fail("MATCH_OVER", "Match already over");
  return OK;
}

/** True if any of `bindings` needs a command-supplied ("chosen") target —
 * used to require/validate `PlayCardCommand.target` before a battlecry with
 * such a selector is ever allowed to resolve (Creature or Spell alike; a
 * Spell whose battlecry needs a target and doesn't get one is the case the
 * plan calls out explicitly, but the same crash-prevention applies to any
 * card type). */
function anyBindingRequiresChosenTarget(
  bindings: CardEffectBinding[],
): boolean {
  return bindings.some(
    (b) => b.trigger.kind === "battlecry" && requiresChosenTarget(b.effect),
  );
}

/**
 * Covers all three `CardType`s. Shared checks (player/match/phase/turn,
 * card-in-hand, known definition, mana) run first; then a per-type branch
 * (Creature: board cap; Spell/Artifact: none beyond mana) plus the
 * chosen-target requirement shared by any card type with a targeted
 * battlecry binding.
 */
export function checkPlayCard(
  state: MatchState,
  ctx: EngineContext,
  playerId: PlayerId,
  instanceId: string,
  target: TargetRef | undefined,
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
  if (def.manaCost > player.mana) {
    return fail(
      "INSUFFICIENT_MANA",
      `"${instanceId}" costs ${def.manaCost}, "${playerId}" has ${player.mana}`,
    );
  }

  switch (def.type) {
    case "Creature":
      if (player.zones.board.length >= state.ruleset.boardCap) {
        return fail(
          "BOARD_FULL",
          `"${playerId}"'s board is at the ${state.ruleset.boardCap} cap`,
        );
      }
      break;
    case "Spell":
    case "Artifact":
      break;
    default: {
      return fail(
        "UNSUPPORTED_CARD_TYPE",
        `"${(def as { type: string }).type}" cards are not implemented`,
      );
    }
  }

  if (anyBindingRequiresChosenTarget(def.effects)) {
    if (!target) {
      return fail(
        "MISSING_TARGET",
        `"${instanceId}" requires a target but none was given`,
      );
    }
    if (!isValidEffectTarget(state, target)) {
      return fail(
        "INVALID_TARGET",
        `"${instanceId}"'s target is not a legal target`,
      );
    }
  }

  return OK;
}

/** Aura-aware: an enemy minion tagged Taunt whose EFFECTIVE health (base +
 * permanent buffs + live auras) is already <= 0 no longer enforces Taunt,
 * even if the death sweep hasn't physically removed it from the board yet
 * (see `effects/auras.ts::isEffectivelyDead`'s doc comment — an aura
 * leaving can drop a minion below zero before the next sweep runs). Using
 * `rules/stats.ts`'s base-only `isDead` here let a Taunt minion kept alive
 * ONLY by a live aura still count as dead, making it legal to attack the
 * hero straight through it. */
export function hasEnemyTaunt(
  state: MatchState,
  playerId: PlayerId,
  ctx: EngineContext,
): boolean {
  const opponentId = getOpponentId(state, playerId);
  const opponent = state.players[opponentId]!;
  return opponent.zones.board.some(
    (c) =>
      hasKeyword(c, "Taunt") && !isEffectivelyDead(state, c.instanceId, ctx),
  );
}

/** All currently-legal attack targets for `playerId`, respecting Taunt.
 * Uses the same aura-aware `isEffectivelyDead` liveness check as
 * `hasEnemyTaunt` (both filters must agree on which Taunt minions count —
 * see that function's doc comment) rather than a bare `hasKeyword` filter,
 * so an effectively-dead Taunt minion doesn't get offered as a target
 * (mandatory or otherwise) that `checkAttack` would then also refuse. */
export function getLegalAttackTargets(
  state: MatchState,
  playerId: PlayerId,
  ctx: EngineContext,
): TargetRef[] {
  const opponentId = getOpponentId(state, playerId);
  const opponent = state.players[opponentId]!;
  const alive = opponent.zones.board.filter(
    (c) => !isEffectivelyDead(state, c.instanceId, ctx),
  );
  const tauntMinions = alive.filter((c) => hasKeyword(c, "Taunt"));
  if (tauntMinions.length > 0) {
    return tauntMinions.map((c) => ({
      kind: "minion" as const,
      instanceId: c.instanceId,
    }));
  }
  const targets: TargetRef[] = alive.map((c) => ({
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
  ctx: EngineContext,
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
    !attacker.canAttack ||
    getEffectiveAttack(state, attackerInstanceId, ctx) <= 0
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
    if (hasEnemyTaunt(state, playerId, ctx)) {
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
  // Same aura-aware liveness check `getLegalAttackTargets` filters its
  // candidate list through (see that function's doc comment) — without
  // it, the one-step window between an aura source leaving (dropping a
  // minion's EFFECTIVE health to/below zero) and the next death sweep
  // physically removing the corpse let a directly-issued `Attack` target
  // it, even though no client ever offered it as a legal option.
  if (isEffectivelyDead(state, targetCard.instanceId, ctx)) {
    return fail(
      "INVALID_TARGET",
      `"${target.instanceId}" is effectively dead and cannot be attacked`,
    );
  }
  if (hasEnemyTaunt(state, playerId, ctx) && !hasKeyword(targetCard, "Taunt")) {
    return fail("TAUNT_ACTIVE", "A Taunt minion must be attacked first");
  }
  return OK;
}
