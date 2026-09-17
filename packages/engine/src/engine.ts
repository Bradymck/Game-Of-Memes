import type { EngineContext } from "./types/cards";
import type {
  CardInstance,
  MatchState,
  PlayerId,
  PlayerState,
  Ruleset,
} from "./types/state";
import type { Command } from "./types/commands";
import type { MatchEvent } from "./types/events";
import { DEFAULT_RULESET } from "./constants";
import { createRng, fisherYates } from "./rng";
import {
  checkAttack,
  checkConcede,
  checkEndTurn,
  checkMulligan,
  checkPlayCreature,
  getLegalAttackTargets,
  getOpponentId,
  type EngineErrorCode,
  type PredicateResult,
} from "./rules/predicates";
import { resolveMulligan } from "./rules/mulligan";
import { beginMainPhase, endTurn as endTurnRules } from "./rules/turn";
import { resolveAttack } from "./rules/combat";
import { updatePlayer } from "./rules/zones";

export type { EngineContext };

export interface CreateMatchPlayerInput {
  id: PlayerId;
  /** Definition ids, in deck-list order (pre-shuffle). */
  deck: string[];
}

export interface CreateMatchInput {
  matchId: string;
  seed: string;
  ruleset?: Ruleset;
  contentVersion?: string;
  players: [CreateMatchPlayerInput, CreateMatchPlayerInput];
}

export interface CreateMatchResult {
  state: MatchState;
  events: MatchEvent[];
}

export interface EngineError {
  code: EngineErrorCode;
  message: string;
  commandType: Command["type"];
}

export type ApplyCommandResult =
  | { ok: true; state: MatchState; events: MatchEvent[] }
  | { ok: false; error: EngineError };

function emptyZones(): PlayerState["zones"] {
  return { deck: [], hand: [], board: [], graveyard: [], secret: [] };
}

/**
 * Builds a match from scratch: validates each deck against the content
 * registry (every id must exist; length must equal `ruleset.deckSize`),
 * instantiates CardInstances with deterministic instanceIds
 * (`${playerId}-${originalDeckIndex}`, assigned BEFORE shuffling so they
 * stay stable regardless of shuffle order), shuffles each deck with the
 * seeded rng, coin-flips the first player, deals starting hands, and enters
 * the mulligan phase (or main, immediately, if the ruleset disables it).
 *
 * DECISION: unlike `applyCommand`, `createMatch` throws on invalid setup
 * (unknown definition id, wrong deck length) rather than returning an
 * `ok:false` result — it's a one-time server-side setup call, not part of
 * the command replay fold, so there's no caller-facing "rejected command"
 * shape for it to fill.
 */
export function createMatch(
  input: CreateMatchInput,
  ctx: EngineContext,
): CreateMatchResult {
  const ruleset = input.ruleset ?? DEFAULT_RULESET;
  const contentVersion = input.contentVersion ?? "0.0.0";

  for (const p of input.players) {
    if (p.deck.length !== ruleset.deckSize) {
      throw new Error(
        `createMatch: player "${p.id}" deck has ${p.deck.length} cards, ruleset requires ${ruleset.deckSize}`,
      );
    }
    for (const definitionId of p.deck) {
      if (!ctx.content.has(definitionId)) {
        throw new Error(
          `createMatch: unknown card definition "${definitionId}" in player "${p.id}"'s deck`,
        );
      }
    }
  }

  const rng = createRng(input.seed, 0);

  const players: Record<PlayerId, PlayerState> = {};
  for (const p of input.players) {
    const instances: CardInstance[] = p.deck.map((definitionId, index) => {
      const def = ctx.content.get(definitionId)!;
      return {
        instanceId: `${p.id}-${index}`,
        definitionId,
        ownerId: p.id,
        baseAttack: def.attack ?? 0,
        baseHealth: def.health ?? 0,
        damageTaken: 0,
        permanentAttackBuff: 0,
        permanentHealthBuff: 0,
        keywords: [...def.keywords],
        attacksRemaining: 0,
        canAttack: false,
        divineShieldActive: false,
        frozen: false,
        silenced: false,
      };
    });
    const shuffledDeck = fisherYates(instances, rng);
    players[p.id] = {
      id: p.id,
      zones: { ...emptyZones(), deck: shuffledDeck },
      artifact: null,
      heroHealth: ruleset.startingHealth,
      heroArmor: 0,
      mana: ruleset.startingMana,
      maxMana: ruleset.startingMana,
      fatigueCounter: 0,
      hasMulliganed: false,
    };
  }

  const playerIds = input.players.map((p) => p.id);
  const firstPlayerId = playerIds[rng.nextInt(playerIds.length)]!;

  for (const playerId of playerIds) {
    const player = players[playerId]!;
    const handSize = Math.min(
      ruleset.startingHandSize,
      player.zones.deck.length,
    );
    players[playerId] = {
      ...player,
      zones: {
        ...player.zones,
        hand: player.zones.deck.slice(0, handSize),
        deck: player.zones.deck.slice(handSize),
      },
    };
  }

  let state: MatchState = {
    matchId: input.matchId,
    ruleset,
    contentVersion,
    seed: input.seed,
    rngCursor: rng.cursor,
    phase: "mulligan",
    turnNumber: 1,
    activePlayerId: firstPlayerId,
    players,
    winnerId: null,
  };

  const events: MatchEvent[] = [
    { type: "MatchStarted", matchId: state.matchId, playerIds, firstPlayerId },
  ];

  if (!ruleset.mulliganEnabled) {
    const started = beginMainPhase(state);
    state = started.state;
    events.push(...started.events);
  }

  return { state, events };
}

function toError(
  check: Extract<PredicateResult, { legal: false }>,
  commandType: Command["type"],
): ApplyCommandResult {
  return {
    ok: false,
    error: { code: check.code, message: check.message, commandType },
  };
}

function playCreature(
  state: MatchState,
  ctx: EngineContext,
  playerId: PlayerId,
  instanceId: string,
  boardIndex: number | undefined,
): { state: MatchState; events: MatchEvent[] } {
  const player = state.players[playerId]!;
  const card = player.zones.hand.find((c) => c.instanceId === instanceId)!;
  const def = ctx.content.get(card.definitionId)!;
  const hasCharge = def.keywords.includes("Charge");
  const hasWindfury = def.keywords.includes("Windfury");
  const hasDivineShield = def.keywords.includes("DivineShield");

  const summoned: CardInstance = {
    ...card,
    canAttack: hasCharge,
    attacksRemaining: hasCharge ? (hasWindfury ? 2 : 1) : 0,
    divineShieldActive: hasDivineShield,
  };

  const insertAt =
    boardIndex === undefined
      ? player.zones.board.length
      : Math.max(0, Math.min(boardIndex, player.zones.board.length));

  const nextState = updatePlayer(state, playerId, (p) => ({
    ...p,
    mana: p.mana - def.manaCost,
    zones: {
      ...p.zones,
      hand: p.zones.hand.filter((c) => c.instanceId !== instanceId),
      board: [
        ...p.zones.board.slice(0, insertAt),
        summoned,
        ...p.zones.board.slice(insertAt),
      ],
    },
  }));

  return {
    state: nextState,
    events: [
      {
        type: "CardPlayed",
        playerId,
        instanceId,
        definitionId: card.definitionId,
      },
      {
        type: "MinionSummoned",
        playerId,
        instanceId,
        definitionId: card.definitionId,
        boardIndex: insertAt,
      },
    ],
  };
}

/**
 * The one authority function. Never mutates `state` — every branch builds
 * fresh objects via `rules/zones.ts::updatePlayer` and structural spreads.
 * Never throws: malformed/illegal commands come back as `{ok:false, error}`.
 */
export function applyCommand(
  state: MatchState,
  command: Command,
  ctx: EngineContext,
): ApplyCommandResult {
  switch (command.type) {
    case "Mulligan": {
      const check = checkMulligan(
        state,
        command.playerId,
        command.keepInstanceIds,
      );
      if (!check.legal) return toError(check, command.type);
      const rng = createRng(state.seed, state.rngCursor);
      const result = resolveMulligan(
        state,
        command.playerId,
        command.keepInstanceIds,
        rng,
      );
      return {
        ok: true,
        state: { ...result.state, rngCursor: rng.cursor },
        events: result.events,
      };
    }
    case "PlayCard": {
      const check = checkPlayCreature(
        state,
        ctx,
        command.playerId,
        command.instanceId,
      );
      if (!check.legal) return toError(check, command.type);
      const result = playCreature(
        state,
        ctx,
        command.playerId,
        command.instanceId,
        command.boardIndex,
      );
      return { ok: true, state: result.state, events: result.events };
    }
    case "Attack": {
      const check = checkAttack(
        state,
        command.playerId,
        command.attackerInstanceId,
        command.target,
      );
      if (!check.legal) return toError(check, command.type);
      const result = resolveAttack(
        state,
        command.playerId,
        command.attackerInstanceId,
        command.target,
      );
      return { ok: true, state: result.state, events: result.events };
    }
    case "EndTurn": {
      const check = checkEndTurn(state, command.playerId);
      if (!check.legal) return toError(check, command.type);
      const result = endTurnRules(state, command.playerId);
      return { ok: true, state: result.state, events: result.events };
    }
    case "Concede": {
      const check = checkConcede(state, command.playerId);
      if (!check.legal) return toError(check, command.type);
      const opponentId = getOpponentId(state, command.playerId);
      const nextState: MatchState = {
        ...state,
        phase: "gameOver",
        winnerId: opponentId,
      };
      return {
        ok: true,
        state: nextState,
        events: [
          { type: "MatchEnded", reason: "concede", winnerId: opponentId },
        ],
      };
    }
    default: {
      const unknown = command as Command;
      return {
        ok: false,
        error: {
          code: "UNKNOWN_COMMAND",
          message: "Unrecognized command",
          commandType: unknown.type,
        },
      };
    }
  }
}

/**
 * Builds the list of currently-legal commands for `playerId` from the same
 * predicate functions `applyCommand` uses. NOTE on Mulligan: enumerating
 * every keep/redraw subset is exponential in hand size and not useful here
 * — this returns one canonical "keep everything" Mulligan command to
 * signal that mulliganing is legal right now; a real client/AI substitutes
 * whatever subset it actually wants to keep.
 */
export function legalCommands(
  state: MatchState,
  playerId: PlayerId,
  ctx: EngineContext,
): Command[] {
  if (state.phase === "gameOver" || !state.players[playerId]) return [];

  const player = state.players[playerId]!;
  const commands: Command[] = [];

  if (state.phase === "mulligan") {
    if (!player.hasMulliganed) {
      commands.push({
        type: "Mulligan",
        playerId,
        keepInstanceIds: player.zones.hand.map((c) => c.instanceId),
      });
    }
    commands.push({ type: "Concede", playerId });
    return commands;
  }

  commands.push({ type: "Concede", playerId });

  if (state.activePlayerId !== playerId) return commands;

  commands.push({ type: "EndTurn", playerId });

  for (const card of player.zones.hand) {
    const check = checkPlayCreature(state, ctx, playerId, card.instanceId);
    if (check.legal) {
      commands.push({
        type: "PlayCard",
        playerId,
        instanceId: card.instanceId,
        boardIndex: player.zones.board.length,
      });
    }
  }

  for (const card of player.zones.board) {
    if (card.frozen || card.attacksRemaining <= 0 || !card.canAttack) continue;
    for (const target of getLegalAttackTargets(state, playerId)) {
      const check = checkAttack(state, playerId, card.instanceId, target);
      if (check.legal) {
        commands.push({
          type: "Attack",
          playerId,
          attackerInstanceId: card.instanceId,
          target,
        });
      }
    }
  }

  return commands;
}
