import { DEFAULT_RULESET } from "./constants";
import {
  targetMatchesScope,
  type ChosenTargetScope,
} from "./effects/selectors";
import type { PlayerView } from "./view";
import {
  checkAttack,
  checkConcede,
  checkEndTurn,
  checkMulligan,
  type EngineErrorCode,
} from "./rules/predicates";
import type { Command, PlayCardCommand, TargetRef } from "./types/commands";
import type { EngineContext } from "./types/cards";
import type {
  CardInstance,
  MatchState,
  PlayerId,
  Ruleset,
} from "./types/state";

/**
 * `checkAttack` (via `hasEnemyTaunt`/`getEffectiveAttack`) now needs an
 * `EngineContext` to resolve aura-bearing card definitions — but a
 * `PlayerView`-only caller deliberately has no `ContentRegistry` (see this
 * file's own SCOPE note above `buildShimState`). This empty registry is
 * the correct stand-in, not a workaround: `buildShimState` already bakes
 * each minion's REAL effective attack/health into `baseAttack`/`baseHealth`
 * with `damageTaken: 0`, so `getEffectiveStats` recomputing aura deltas off
 * an always-empty registry (`content.get` always returns `undefined`,
 * which `effects/auras.ts::accumulateAuraDelta` treats as "no contribution
 * from this source") adds exactly zero on top of numbers that are already
 * final — reproducing the view's own effective stats instead of silently
 * re-deriving (and risking disagreeing with) them from scratch.
 */
const SHIM_CTX: EngineContext = {
  content: { get: () => undefined, has: () => false },
};

/**
 * Client-side / AI-side legality check that needs only a `PlayerView`, not
 * the authoritative `MatchState` or `EngineContext` — the whole point being
 * that a client (or an AI policy operating over `PlayerView`, per stage 4)
 * can pre-filter its own affordances without ever touching hidden
 * information or a copy of the match's live state.
 *
 * SCOPE: this only ever validates commands where `command.playerId ===
 * view.you`. `isLegalFromView` is fundamentally a check of "can *I* do
 * this right now", not a general oracle over arbitrary players' commands —
 * a view has no visibility into the opponent's hand/deck, so it cannot
 * (and must not pretend to) decide the legality of an opponent-authored
 * command for any hidden-info-dependent reason. For any `command.playerId`
 * other than `view.you` (but still a real player in this match), this
 * returns `true` unconditionally — "cannot be ruled out from this view;
 * defer to the server" — rather than fabricating a verdict it has no basis
 * for.
 *
 * FIDELITY: for every one of the plan's listed decidable-from-view checks —
 * own turn, own mana (`PlayCard`, via the view's already-computed
 * `canPlay`), own board cap (ditto), attacker legality, Taunt restriction,
 * target existence in public zones, spell/battlecry target requirements —
 * this function reuses the SAME exported predicate functions
 * (`rules/predicates.ts`) the server's `applyCommand` uses, run against a
 * `MatchState`-shaped adapter built from the view (see `buildShimState`
 * below), not a re-implementation of any rule. The one place it cannot
 * reuse a predicate directly is `PlayCard`'s mana/board-cap decision, which
 * needs `ContentRegistry` lookups (`def.manaCost`, `def.type`) that
 * `isLegalFromView` deliberately does not receive — that decision was
 * ALREADY made, correctly, by the real `checkPlayCard` at `view()`
 * construction time and baked into `CardInstanceView.canPlay`; this
 * function only re-validates command SHAPE (hand membership, target
 * presence/existence) on top of that precomputed verdict. See
 * `checkPlayCardFromView` below for the exact reasoning on why this can
 * never disagree with `applyCommand` on the legal/illegal boolean, even
 * though it can't always name the identical `EngineErrorCode`.
 */

/** Extra code for the one case genuinely undecidable from a view alone:
 * `CardInstanceView.canPlay` says no, but the view doesn't carry enough
 * (mana cost, card type) to know whether the real reason was
 * `INSUFFICIENT_MANA` or `BOARD_FULL`. The boolean verdict (illegal) still
 * matches the server exactly — only the code is coarser. */
export type ViewLegalityCode = EngineErrorCode | "NOT_PLAYABLE_FROM_VIEW";

export type ViewLegalityResult =
  true | { legal: false; code: ViewLegalityCode; message: string };

/**
 * Builds a `MatchState` sufficient for — and ONLY for — the specific
 * predicate calls `isLegalFromView` makes below (`checkMulligan`,
 * `checkEndTurn`, `checkConcede`, `checkAttack` + their transitive helpers
 * `getOpponentId`/`playerExists`/`isMatchOver`/`hasEnemyTaunt`). It is NOT
 * a faithful reconstruction of the real match state:
 *
 * - `seed`/`rngCursor`/`nextInstanceSeq` are dummy placeholders — none of
 *   the predicates above ever read them.
 * - `ruleset` is `DEFAULT_RULESET` regardless of the real match's ruleset —
 *   none of the predicates above read `state.ruleset` either (only
 *   `checkPlayCard`'s board-cap branch does, and `isLegalFromView` never
 *   calls `checkPlayCard` — see `checkPlayCardFromView`).
 * - `zones.deck`/`zones.graveyard` are always `[]` and a player's
 *   `artifact` is always `null` — none of the predicates above read deck
 *   contents, graveyard contents, or the artifact slot.
 * - An opponent's `zones.hand` is always `[]` (their real hand is hidden);
 *   this is safe ONLY because `checkMulligan` (the one predicate that reads
 *   hand contents) is never invoked for anyone but `view.you` (see the
 *   `command.playerId !== view.you` early-return above).
 * - Every board minion is reconstructed with `damageTaken: 0` and
 *   `baseHealth` set to its EFFECTIVE current health from the view. This
 *   makes the shim's `isDead()` always false for any minion present in the
 *   view's board arrays — which is exactly correct, since a dead minion
 *   is swept from the board immediately (see `effects/selectors.ts`'s
 *   `isValidEffectTarget` comment: "board membership already implies
 *   alive"). No raw base-stat/damage split is available from a view (nor
 *   should be — that's an internals detail), so this is the accurate
 *   reconstruction, not an approximation.
 *
 * Do not reuse this for anything beyond the calls in this file.
 */
function buildShimState(view: PlayerView): MatchState {
  const ruleset: Ruleset = DEFAULT_RULESET;

  return {
    matchId: view.matchId,
    ruleset,
    contentVersion: view.contentVersion,
    seed: "",
    rngCursor: 0,
    phase: view.phase,
    turnNumber: view.turnNumber,
    activePlayerId: view.activePlayerId,
    winnerId: view.winnerId,
    nextInstanceSeq: 0,
    players: {
      [view.you]: {
        id: view.you,
        zones: {
          hand: view.self.hand.map((c) => ({
            instanceId: c.instanceId,
            definitionId: c.definitionId,
            ownerId: view.you,
            baseAttack: 0,
            baseHealth: 0,
            damageTaken: 0,
            permanentAttackBuff: 0,
            permanentHealthBuff: 0,
            keywords: [],
            attacksRemaining: 0,
            canAttack: false,
            divineShieldActive: false,
            frozen: false,
            silenced: false,
            durabilityRemaining: null,
            summonedTurn: 0,
            frozenOnTurn: null,
          })),
          board: view.self.board.map((m) => minionViewToShimCard(m, view.you)),
          deck: [],
          graveyard: [],
          secret: [],
        },
        artifact: null,
        heroHealth: view.self.heroHealth,
        heroArmor: view.self.heroArmor,
        mana: view.self.mana,
        maxMana: view.self.maxMana,
        fatigueCounter: view.self.fatigueCounter,
        hasMulliganed: view.self.hasMulliganed,
      },
      [view.opponent.id]: {
        id: view.opponent.id,
        zones: {
          hand: [],
          board: view.opponent.board.map((m) =>
            minionViewToShimCard(m, view.opponent.id),
          ),
          deck: [],
          graveyard: [],
          secret: [],
        },
        artifact: null,
        heroHealth: view.opponent.heroHealth,
        heroArmor: view.opponent.heroArmor,
        mana: view.opponent.mana,
        maxMana: view.opponent.maxMana,
        fatigueCounter: view.opponent.fatigueCounter,
        hasMulliganed: false,
      },
    },
  };
}

function minionViewToShimCard(
  m: PlayerView["self"]["board"][number],
  ownerId: PlayerId,
): CardInstance {
  return {
    instanceId: m.instanceId,
    definitionId: m.definitionId,
    ownerId,
    baseAttack: m.attack,
    baseHealth: m.health,
    damageTaken: 0,
    permanentAttackBuff: 0,
    permanentHealthBuff: 0,
    keywords: m.keywords,
    attacksRemaining: m.attacksRemaining,
    canAttack: m.canAttack,
    divineShieldActive: m.divineShieldActive,
    frozen: m.frozen,
    silenced: m.silenced,
    durabilityRemaining: null,
    summonedTurn: 0,
    frozenOnTurn: null,
  };
}

/** Existence and scope check over the view's PUBLIC zones only — the exact
 * same rule `effects/selectors.ts::isValidEffectTarget` applies to a real
 * `MatchState` (target kind must match `scope`, a hero target is valid iff
 * that player exists, and a minion target is valid iff it's on some player's
 * board), re-expressed over a `PlayerView`'s board arrays instead of
 * `state.players[..].zones.board`. */
function isValidTargetInView(
  view: PlayerView,
  target: TargetRef,
  scope: ChosenTargetScope = "any",
): boolean {
  if (!targetMatchesScope(target, scope)) return false;
  if (target.kind === "hero") {
    return target.playerId === view.you || target.playerId === view.opponent.id;
  }
  return (
    view.self.board.some((m) => m.instanceId === target.instanceId) ||
    view.opponent.board.some((m) => m.instanceId === target.instanceId)
  );
}

/**
 * `PlayCard` legality from a view. Checks are ordered so that every
 * STRUCTURAL reason (wrong phase, not your turn, card not in hand, missing/
 * invalid target) is decided with the exact `EngineErrorCode` the real
 * `checkPlayCard` would produce, in the same relative order, before ever
 * consulting the view's precomputed `canPlay` flag. Only once every
 * structural check has passed does this fall back to `canPlay` — the one
 * case that flag is needed for is "mana/board-cap said no but everything
 * about the command's shape was fine", which is undecidable from a view
 * without `ContentRegistry` access. That ordering guarantees this can
 * never disagree with `applyCommand` on the legal/illegal boolean:
 *   - real failure on phase/turn/hand-membership -> same check fails here
 *     first, same code.
 *   - real failure on mana/board-cap (before the target-requirement check
 *     even runs) -> `canPlay` is false -> illegal here too (generic code).
 *   - real failure on missing/invalid target (mana+cap+type all passed) ->
 *     decided here directly from `requiresTarget`/`isValidTargetInView`,
 *     matching exactly.
 *   - real success -> every check here passes and `canPlay` is true ->
 *     legal.
 */
function checkPlayCardFromView(
  view: PlayerView,
  command: PlayCardCommand,
): ViewLegalityResult {
  if (view.phase === "gameOver") {
    return { legal: false, code: "MATCH_OVER", message: "Match already over" };
  }
  if (view.phase !== "main") {
    return {
      legal: false,
      code: "WRONG_PHASE",
      message: "PlayCard is only legal during the main phase",
    };
  }
  if (view.activePlayerId !== view.you) {
    return {
      legal: false,
      code: "NOT_YOUR_TURN",
      message: `It is not "${view.you}"'s turn`,
    };
  }

  const handCard = view.self.hand.find(
    (c) => c.instanceId === command.instanceId,
  );
  if (!handCard) {
    return {
      legal: false,
      code: "CARD_NOT_IN_HAND",
      message: `"${command.instanceId}" is not in "${view.you}"'s hand`,
    };
  }

  if (handCard.requiresTarget) {
    const scope = handCard.targetScope ?? "any";
    if (!command.target) {
      return {
        legal: false,
        code: "MISSING_TARGET",
        message: `"${command.instanceId}" requires a target but none was given`,
      };
    }
    if (!isValidTargetInView(view, command.target, scope)) {
      return {
        legal: false,
        code: "INVALID_TARGET",
        message:
          scope === "minion" && command.target.kind === "hero"
            ? `"${command.instanceId}" can only target a minion`
            : `"${command.instanceId}"'s target is not a legal target`,
      };
    }
  }

  if (!handCard.canPlay) {
    return {
      legal: false,
      code: "NOT_PLAYABLE_FROM_VIEW",
      message: `"${command.instanceId}" is not currently playable (mana or board-cap reason not resolvable from a view)`,
    };
  }

  return true;
}

/** Message shared by both server-only commands' rejection below — a view
 * has no basis for ever construct either, and the one real client here
 * (a browser/AI) has no legitimate reason to ask "can I do this" about a
 * command it can never legally send in the first place. */
const SERVER_ONLY_MESSAGE =
  "is a server-only command; no client may ever issue it directly";

export function isLegalFromView(
  view: PlayerView,
  command: Command,
): ViewLegalityResult {
  // `Timeout`/`Abort` are handled before the `command.playerId !== view.you`
  // check below because `AbortCommand` has no `playerId` field at all — see
  // `types/commands.ts`. Both are unconditionally illegal from any view:
  // `legalCommands` never generates them and `MatchRoom` rejects a
  // client-sent one outright before it ever reaches `applyCommand` (see
  // that file's `webSocketMessage`), so a view-level check that ever said
  // "legal" here would be lying about a command no client path can use.
  if (command.type === "Abort") {
    return {
      legal: false,
      code: "UNKNOWN_COMMAND",
      message: `"Abort" ${SERVER_ONLY_MESSAGE}`,
    };
  }
  if (command.type === "Timeout") {
    return {
      legal: false,
      code: "UNKNOWN_COMMAND",
      message: `"Timeout" ${SERVER_ONLY_MESSAGE}`,
    };
  }

  if (command.playerId !== view.you) {
    if (command.playerId !== view.opponent.id) {
      return {
        legal: false,
        code: "UNKNOWN_PLAYER",
        message: `Unknown player "${command.playerId}"`,
      };
    }
    // Cannot decide another player's command from this player's own view —
    // their hand/deck are hidden. Defer to the server.
    return true;
  }

  switch (command.type) {
    case "Mulligan": {
      const shim = buildShimState(view);
      const result = checkMulligan(shim, view.you, command.keepInstanceIds);
      return result.legal
        ? true
        : { legal: false, code: result.code, message: result.message };
    }
    case "EndTurn": {
      const shim = buildShimState(view);
      const result = checkEndTurn(shim, view.you);
      return result.legal
        ? true
        : { legal: false, code: result.code, message: result.message };
    }
    case "Concede": {
      const shim = buildShimState(view);
      const result = checkConcede(shim, view.you);
      return result.legal
        ? true
        : { legal: false, code: result.code, message: result.message };
    }
    case "Attack": {
      const shim = buildShimState(view);
      const result = checkAttack(
        shim,
        view.you,
        command.attackerInstanceId,
        command.target,
        SHIM_CTX,
      );
      return result.legal
        ? true
        : { legal: false, code: result.code, message: result.message };
    }
    case "PlayCard":
      return checkPlayCardFromView(view, command);
    default: {
      const exhaustive: never = command;
      return exhaustive;
    }
  }
}
