import { buildCandidates } from "@gom/ai";
import type { AIPolicy } from "@gom/ai";
import { applyCommand, createMatch } from "../src/engine";
import { view } from "../src/view";
import { createRng } from "../src/rng";
import { DEFAULT_RULESET } from "../src/constants";
import {
  allKnownInstanceIds,
  checkStepInvariants,
} from "../src/sim/invariants";
import type {
  CardDefinition,
  ContentRegistry,
  EngineContext,
} from "../src/types/cards";
import type { MatchState, PlayerId, Ruleset } from "../src/types/state";
import { sampleDeck } from "./deckSampler";
import type { Rng } from "../src/rng";

/**
 * Headless AI-vs-AI simulation harness: no Node APIs, no `console`, no
 * `Math.random` — everything platform-specific (arg parsing, `process`,
 * printing JSON) lives in `sim/cli.ts` instead. Drives each match with the
 * exact loop shape the plan specifies: `createMatch`, then repeatedly ask
 * the active player's `AIPolicy` (from `@gom/ai`) for a command out of
 * `buildCandidates(view(state, activeId, ctx))` and apply it, running the
 * stage-3 invariant checks (`src/sim/invariants.ts` — the SAME functions
 * `__tests__/invariants.property.test.ts` uses) after every command.
 *
 * `@gom/ai` is a devDependency of `@gom/engine` used only by this file and
 * `sim/cli.ts` — neither is part of the library barrel (`src/index.ts`),
 * so `packages/engine`'s actual shipped surface still has zero runtime
 * dependencies. This mirrors `fast-check` being a devDependency used only
 * by `__tests__/*`.
 */

const PLAYER_A: PlayerId = "A";
const PLAYER_B: PlayerId = "B";
const HARD_COMMAND_CAP = 300;

export type DeckSampler = (
  definitions: CardDefinition[],
  size: number,
  rng: Rng,
) => string[];

export interface RunMatchesInput {
  matches: number;
  seed: string;
  policyA: AIPolicy;
  policyB: AIPolicy;
  content: CardDefinition[];
  deckSampler?: DeckSampler;
  ruleset?: Ruleset;
}

export interface PerDefinitionStats {
  played: number;
  winsWhenPlayed: number;
}

export interface SimStats {
  games: number;
  winsA: number;
  winsB: number;
  /** Always 0 today: every match ends via `hero_death` or `concede` — there
   * is no engine-level draw condition. A match that hits `HARD_COMMAND_CAP`
   * without a winner is the one way this could become nonzero; it is also
   * always counted in `invariantViolations` when it happens (see below),
   * so a nonzero `draws` here is itself a signal something degenerate
   * happened, not a normal outcome to expect. */
  draws: number;
  avgTurns: number;
  avgCommands: number;
  maxCommands: number;
  perDefinition: Record<string, PerDefinitionStats>;
  invariantViolations: number;
}

function buildRegistry(definitions: CardDefinition[]): ContentRegistry {
  const byId = new Map(definitions.map((d) => [d.id, d]));
  return { get: (id) => byId.get(id), has: (id) => byId.has(id) };
}

interface OneMatchResult {
  winnerId: PlayerId | null;
  turnNumber: number;
  commandCount: number;
  invariantViolations: number;
  /** Definition ids each player played at least once this match — used to
   * attribute one "played" (and, if that player won, one
   * "winsWhenPlayed") per definition per game, not per individual copy
   * played. */
  playedByPlayer: Record<PlayerId, Set<string>>;
}

function runOneMatch(
  matchSeed: string,
  ctx: EngineContext,
  definitions: CardDefinition[],
  sampler: DeckSampler,
  ruleset: Ruleset,
  policyA: AIPolicy,
  policyB: AIPolicy,
): OneMatchResult {
  const deckRng = createRng(`${matchSeed}-decks`, 0);
  const deckA = sampler(definitions, ruleset.deckSize, deckRng);
  const deckB = sampler(definitions, ruleset.deckSize, deckRng);
  // A separate RNG stream from the match's own seed — AI decisions must
  // never advance or depend on the authoritative match RNG (see
  // `packages/ai/src/policy.ts`'s doc comment).
  const aiRng = createRng(`${matchSeed}-ai`, 0);

  const created = createMatch(
    {
      matchId: matchSeed,
      seed: matchSeed,
      ruleset,
      players: [
        { id: PLAYER_A, deck: deckA },
        { id: PLAYER_B, deck: deckB },
      ],
    },
    ctx,
  );

  let state: MatchState = created.state;
  const knownIds = allKnownInstanceIds(state);
  const policies: Record<PlayerId, AIPolicy> = {
    [PLAYER_A]: policyA,
    [PLAYER_B]: policyB,
  };
  const playedByPlayer: Record<PlayerId, Set<string>> = {
    [PLAYER_A]: new Set(),
    [PLAYER_B]: new Set(),
  };

  let commandCount = 0;
  let invariantViolations = 0;

  const step = (playerId: PlayerId): boolean => {
    if (state.phase === "gameOver") return false;
    const v = view(state, playerId, ctx);
    const candidates = buildCandidates(v);
    if (candidates.length === 0) return false;

    const command = policies[playerId]!(v, candidates, aiRng);
    const before = state;
    const result = applyCommand(state, command, ctx);
    commandCount += 1;

    if (!result.ok) {
      // A well-behaved AIPolicy never returns a command outside its own
      // candidate list (asserted directly in `packages/ai`'s own test
      // suite) — this only fires for a misbehaving policy, and is treated
      // as an invariant violation rather than a thrown error so one bad
      // policy can't crash an entire `runMatches` batch.
      invariantViolations += 1;
      return false;
    }

    invariantViolations += checkStepInvariants(
      before,
      result.state,
      result.events,
      ctx,
      knownIds,
    ).length;

    for (const event of result.events) {
      if (event.type === "CardPlayed") {
        playedByPlayer[event.playerId]?.add(event.definitionId);
      }
    }

    state = result.state;
    return true;
  };

  while (state.phase !== "gameOver" && commandCount < HARD_COMMAND_CAP) {
    if (state.phase === "mulligan") {
      let progressed = false;
      for (const playerId of [PLAYER_A, PLAYER_B]) {
        if (state.players[playerId]?.hasMulliganed) continue;
        if (step(playerId)) progressed = true;
        if (state.phase !== "mulligan") break;
      }
      if (!progressed) break;
      continue;
    }
    if (!step(state.activePlayerId)) break;
  }

  if (state.phase !== "gameOver" && commandCount >= HARD_COMMAND_CAP) {
    invariantViolations += 1;
  }

  return {
    winnerId: state.winnerId,
    turnNumber: state.turnNumber,
    commandCount,
    invariantViolations,
    playedByPlayer,
  };
}

export function runMatches(input: RunMatchesInput): SimStats {
  const ruleset = input.ruleset ?? DEFAULT_RULESET;
  const sampler = input.deckSampler ?? sampleDeck;
  const ctx: EngineContext = { content: buildRegistry(input.content) };

  let winsA = 0;
  let winsB = 0;
  let draws = 0;
  let totalTurns = 0;
  let totalCommands = 0;
  let maxCommands = 0;
  let invariantViolations = 0;
  const perDefinition: Record<string, PerDefinitionStats> = {};

  const recordPlayed = (definitionId: string, won: boolean): void => {
    const entry = perDefinition[definitionId] ?? {
      played: 0,
      winsWhenPlayed: 0,
    };
    entry.played += 1;
    if (won) entry.winsWhenPlayed += 1;
    perDefinition[definitionId] = entry;
  };

  for (let i = 0; i < input.matches; i++) {
    const result = runOneMatch(
      `${input.seed}-match-${i}`,
      ctx,
      input.content,
      sampler,
      ruleset,
      input.policyA,
      input.policyB,
    );

    if (result.winnerId === PLAYER_A) winsA += 1;
    else if (result.winnerId === PLAYER_B) winsB += 1;
    else draws += 1;

    totalTurns += result.turnNumber;
    totalCommands += result.commandCount;
    if (result.commandCount > maxCommands) maxCommands = result.commandCount;
    invariantViolations += result.invariantViolations;

    for (const definitionId of result.playedByPlayer[PLAYER_A]!) {
      recordPlayed(definitionId, result.winnerId === PLAYER_A);
    }
    for (const definitionId of result.playedByPlayer[PLAYER_B]!) {
      recordPlayed(definitionId, result.winnerId === PLAYER_B);
    }
  }

  return {
    games: input.matches,
    winsA,
    winsB,
    draws,
    avgTurns: input.matches > 0 ? totalTurns / input.matches : 0,
    avgCommands: input.matches > 0 ? totalCommands / input.matches : 0,
    maxCommands,
    perDefinition,
    invariantViolations,
  };
}
