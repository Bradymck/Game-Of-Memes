import { resolveEffects } from "./effects/resolveQueue";
import { collectBattlecryTriggeredEffects } from "./effects/triggers";
import { summonEntryAttackState } from "./effects/keywords";
import { getEffectiveAttack } from "./effects/auras";
import { allPossibleTargets, requiresChosenTarget } from "./effects/selectors";
import type { EngineContext } from "./types/cards";
import type {
  CardInstance,
  MatchState,
  PlayerId,
  PlayerState,
  Ruleset,
} from "./types/state";
import type { Command, TargetRef } from "./types/commands";
import type { MatchEvent } from "./types/events";
import { DEFAULT_RULESET } from "./constants";
import { createRng, fisherYates } from "./rng";
import {
  checkAbort,
  checkAttack,
  checkConcede,
  checkEndTurn,
  checkMulligan,
  checkPlayCard,
  checkTimeout,
  getLegalAttackTargets,
  getOpponentId,
  type EngineErrorCode,
  type PredicateResult,
} from "./rules/predicates";
import { resolveMulligan } from "./rules/mulligan";
import { beginMainPhase, endTurn as endTurnRules } from "./rules/turn";
import { resolveAttack } from "./rules/combat";
import { checkHeroDeaths, sweepDeaths } from "./rules/deaths";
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
        durabilityRemaining:
          def.type === "Artifact" ? (def.durability ?? 1) : null,
        // Not on a board yet — meaningless until `playCreature`/the
        // `summon` primitive overwrites it with the real placement turn.
        summonedTurn: 0,
        frozenOnTurn: null,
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
    nextInstanceSeq: 0,
  };

  const events: MatchEvent[] = [
    { type: "MatchStarted", matchId: state.matchId, playerIds, firstPlayerId },
  ];

  if (!ruleset.mulliganEnabled) {
    const started = beginMainPhase(state, ctx);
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

/** PlayCard(Creature): places `card` onto its owner's board, then resolves
 * its battlecry bindings (if any). Spell and Artifact have their own play
 * functions below (`playSpell`, `playArtifact`) since they don't join the
 * board the same way. */
function playCreature(
  state: MatchState,
  ctx: EngineContext,
  playerId: PlayerId,
  card: CardInstance,
  boardIndex: number | undefined,
  target: TargetRef | undefined,
): { state: MatchState; events: MatchEvent[] } {
  const def = ctx.content.get(card.definitionId)!;
  const attackState = summonEntryAttackState(def);

  const summoned: CardInstance = {
    ...card,
    canAttack: attackState.canAttack,
    attacksRemaining: attackState.attacksRemaining,
    divineShieldActive: def.keywords.includes("DivineShield"),
    summonedTurn: state.turnNumber,
  };

  const player = state.players[playerId]!;
  const insertAt =
    boardIndex === undefined
      ? player.zones.board.length
      : Math.max(0, Math.min(boardIndex, player.zones.board.length));

  let nextState = updatePlayer(state, playerId, (p) => ({
    ...p,
    mana: p.mana - def.manaCost,
    zones: {
      ...p.zones,
      hand: p.zones.hand.filter((c) => c.instanceId !== card.instanceId),
      board: [
        ...p.zones.board.slice(0, insertAt),
        summoned,
        ...p.zones.board.slice(insertAt),
      ],
    },
  }));

  const events: MatchEvent[] = [
    {
      type: "CardPlayed",
      playerId,
      instanceId: card.instanceId,
      definitionId: card.definitionId,
    },
    {
      type: "MinionSummoned",
      playerId,
      instanceId: card.instanceId,
      definitionId: card.definitionId,
      boardIndex: insertAt,
    },
  ];

  const battlecry = collectBattlecryTriggeredEffects(summoned, ctx, target);
  if (battlecry.length > 0) {
    const resolved = resolveEffects(nextState, battlecry, ctx);
    nextState = resolved.state;
    events.push(...resolved.events);
  }

  return { state: nextState, events };
}

/** Spell: pay mana, resolve its (battlecry-triggered) on-play effect, then
 * move straight to the graveyard — a Spell never occupies a zone other than
 * hand→graveyard. */
function playSpell(
  state: MatchState,
  ctx: EngineContext,
  playerId: PlayerId,
  card: CardInstance,
  target: TargetRef | undefined,
): { state: MatchState; events: MatchEvent[] } {
  const def = ctx.content.get(card.definitionId)!;

  let nextState = updatePlayer(state, playerId, (p) => ({
    ...p,
    mana: p.mana - def.manaCost,
    zones: {
      ...p.zones,
      hand: p.zones.hand.filter((c) => c.instanceId !== card.instanceId),
      graveyard: [...p.zones.graveyard, card],
    },
  }));

  const events: MatchEvent[] = [
    {
      type: "CardPlayed",
      playerId,
      instanceId: card.instanceId,
      definitionId: card.definitionId,
    },
  ];

  const battlecry = collectBattlecryTriggeredEffects(card, ctx, target);
  if (battlecry.length > 0) {
    const resolved = resolveEffects(nextState, battlecry, ctx);
    nextState = resolved.state;
    events.push(...resolved.events);
  }

  return { state: nextState, events };
}

/** Artifact: pay mana, replace any existing Artifact (which goes to the
 * graveyard — an `ArtifactDestroyed` event, not a death sweep, since
 * replacement isn't a durability-zero death), occupy the slot, then resolve
 * its on-play battlecry bindings if any. Runs the death sweep immediately
 * after: displacing the old Artifact can remove an aura source and drop
 * some other minion's effective health to or below its damage taken. */
function playArtifact(
  state: MatchState,
  ctx: EngineContext,
  playerId: PlayerId,
  card: CardInstance,
  target: TargetRef | undefined,
): { state: MatchState; events: MatchEvent[] } {
  const def = ctx.content.get(card.definitionId)!;
  const player = state.players[playerId]!;
  const previous = player.artifact;

  const equipped: CardInstance = {
    ...card,
    durabilityRemaining: def.durability ?? 1,
  };

  let nextState = updatePlayer(state, playerId, (p) => ({
    ...p,
    mana: p.mana - def.manaCost,
    artifact: equipped,
    zones: {
      ...p.zones,
      hand: p.zones.hand.filter((c) => c.instanceId !== card.instanceId),
      graveyard: previous
        ? [...p.zones.graveyard, previous]
        : p.zones.graveyard,
    },
  }));

  const events: MatchEvent[] = [
    {
      type: "CardPlayed",
      playerId,
      instanceId: card.instanceId,
      definitionId: card.definitionId,
    },
  ];
  if (previous) {
    events.push({
      type: "ArtifactDestroyed",
      playerId,
      instanceId: previous.instanceId,
      definitionId: previous.definitionId,
    });
  }

  const battlecry = collectBattlecryTriggeredEffects(equipped, ctx, target);
  if (battlecry.length > 0) {
    const resolved = resolveEffects(nextState, battlecry, ctx);
    nextState = resolved.state;
    events.push(...resolved.events);
  }

  return { state: nextState, events };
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
        ctx,
      );
      return {
        ok: true,
        state: { ...result.state, rngCursor: rng.cursor },
        events: result.events,
      };
    }
    case "PlayCard": {
      const check = checkPlayCard(
        state,
        ctx,
        command.playerId,
        command.instanceId,
        command.target,
      );
      if (!check.legal) return toError(check, command.type);

      const player = state.players[command.playerId]!;
      const card = player.zones.hand.find(
        (c) => c.instanceId === command.instanceId,
      )!;
      const def = ctx.content.get(card.definitionId)!;

      const result =
        def.type === "Creature"
          ? playCreature(
              state,
              ctx,
              command.playerId,
              card,
              command.boardIndex,
              command.target,
            )
          : def.type === "Spell"
            ? playSpell(state, ctx, command.playerId, card, command.target)
            : playArtifact(state, ctx, command.playerId, card, command.target);

      // Death sweep + deathrattle resolution + hero-death check, guarded
      // by the same `phase !== "gameOver"` check Attack/EndTurn already
      // use below — necessary even when the played card has no battlecry
      // (an empty battlecry queue makes `playCreature`/`playSpell`/
      // `playArtifact` skip `resolveEffects` entirely, which is the only
      // other place a sweep would otherwise happen) — playing an Artifact
      // that displaces an aura source, or a Creature that occupies the
      // last board slot, can drop some OTHER minion's effective health to
      // or below its damage taken with no battlecry involved at all. The
      // outer guard means none of this runs at all once the card's OWN
      // battlecry has already ended the match (`resolveEffects` runs this
      // exact sweep/hero-death sequence after every primitive it
      // processes, so nothing here has anything left to find once
      // `nextState.phase` is already "gameOver" — but the guard is what
      // makes that a structural guarantee instead of an incidental one).
      let nextState = result.state;
      const events = [...result.events];

      if (nextState.phase !== "gameOver") {
        const sweep = sweepDeaths(nextState, ctx);
        nextState = sweep.state;
        events.push(...sweep.events);

        if (sweep.triggered.length > 0) {
          const resolved = resolveEffects(nextState, sweep.triggered, ctx);
          nextState = resolved.state;
          events.push(...resolved.events);
        }

        if (nextState.phase !== "gameOver") {
          const heroCheck = checkHeroDeaths(nextState);
          nextState = heroCheck.state;
          events.push(...heroCheck.events);
        }
      }

      return { ok: true, state: nextState, events };
    }
    case "Attack": {
      const check = checkAttack(
        state,
        command.playerId,
        command.attackerInstanceId,
        command.target,
        ctx,
      );
      if (!check.legal) return toError(check, command.type);

      const combat = resolveAttack(
        state,
        ctx,
        command.playerId,
        command.attackerInstanceId,
        command.target,
      );
      let nextState = combat.state;
      const events = [...combat.events];

      // Deathrattles first, THEN the hero-death check — matching
      // `resolveEffects`'s own per-primitive ordering (sweep -> resolve
      // triggered -> hero-death check). Checking hero death first would
      // drop a lethal attack's own deathrattles: an attack that kills both
      // the defender AND the opponent's hero in one blow must still let
      // the defender's deathrattle resolve before the match is allowed to
      // end.
      if (nextState.phase !== "gameOver" && combat.triggered.length > 0) {
        const resolved = resolveEffects(nextState, combat.triggered, ctx);
        nextState = resolved.state;
        events.push(...resolved.events);
      }

      if (nextState.phase !== "gameOver") {
        const heroCheck = checkHeroDeaths(nextState);
        nextState = heroCheck.state;
        events.push(...heroCheck.events);
      }

      return { ok: true, state: nextState, events };
    }
    case "EndTurn": {
      const check = checkEndTurn(state, command.playerId);
      if (!check.legal) return toError(check, command.type);
      const result = endTurnRules(state, command.playerId, ctx);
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
    case "Timeout": {
      // Server-only (see `types/commands.ts::TimeoutCommand`) — identical
      // state transition to `Concede`, distinguished only by the wire
      // event's `reason`, which is now first-class engine output instead
      // of a post-hoc relabel of a `Concede` event (see `MatchRoom.ts`'s
      // removed `relabelMatchEndedReason`).
      const check = checkTimeout(state, command.playerId);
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
          { type: "MatchEnded", reason: "timeout", winnerId: opponentId },
        ],
      };
    }
    case "Abort": {
      // Server-only (see `types/commands.ts::AbortCommand`) — no winner,
      // no player at fault (e.g. `MatchRoom`'s room-expiry safety net).
      const check = checkAbort(state);
      if (!check.legal) return toError(check, command.type);
      const nextState: MatchState = {
        ...state,
        phase: "gameOver",
        winnerId: null,
      };
      return {
        ok: true,
        state: nextState,
        events: [{ type: "MatchEnded", reason: "aborted", winnerId: null }],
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

/** Every legal PlayCard variant for `card` in `playerId`'s hand: one
 * untargeted command if it doesn't need a chosen target, otherwise one
 * command per currently-valid target. */
function playCardVariants(
  state: MatchState,
  ctx: EngineContext,
  playerId: PlayerId,
  card: CardInstance,
  boardIndex: number | undefined,
): Command[] {
  const def = ctx.content.get(card.definitionId);
  if (!def) return [];
  const needsTarget = def.effects.some(
    (b) => b.trigger.kind === "battlecry" && requiresChosenTarget(b.effect),
  );

  if (!needsTarget) {
    const check = checkPlayCard(
      state,
      ctx,
      playerId,
      card.instanceId,
      undefined,
    );
    if (!check.legal) return [];
    return [
      { type: "PlayCard", playerId, instanceId: card.instanceId, boardIndex },
    ];
  }

  const commands: Command[] = [];
  for (const target of allPossibleTargets(state)) {
    const check = checkPlayCard(state, ctx, playerId, card.instanceId, target);
    if (check.legal) {
      commands.push({
        type: "PlayCard",
        playerId,
        instanceId: card.instanceId,
        target,
        boardIndex,
      });
    }
  }
  return commands;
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
    const def = ctx.content.get(card.definitionId);
    const boardIndex =
      def?.type === "Creature" ? player.zones.board.length : undefined;
    commands.push(...playCardVariants(state, ctx, playerId, card, boardIndex));
  }

  for (const card of player.zones.board) {
    if (
      card.frozen ||
      card.attacksRemaining <= 0 ||
      !card.canAttack ||
      getEffectiveAttack(state, card.instanceId, ctx) <= 0
    ) {
      continue;
    }
    for (const target of getLegalAttackTargets(state, playerId, ctx)) {
      const check = checkAttack(state, playerId, card.instanceId, target, ctx);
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
