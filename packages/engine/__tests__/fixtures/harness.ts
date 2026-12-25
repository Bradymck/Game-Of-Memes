import { applyCommand, createMatch } from "../../src/engine";
import { DEFAULT_RULESET } from "../../src/constants";
import type { EngineContext } from "../../src/types/cards";
import type { TargetRef } from "../../src/types/commands";
import type { MatchState, PlayerId } from "../../src/types/state";
import type { Ruleset } from "../../src/types/state";
import type { MatchEvent } from "../../src/types/events";
import { createTestRegistry, repeatedDeck } from "./content";

export const P1: PlayerId = "p1";
export const P2: PlayerId = "p2";

/** 10 starting/max mana from turn 1 — lets a single turn play several cheap
 * cards in a row without a multi-turn setup dance. Effects tests almost
 * always want this instead of `DEFAULT_RULESET`. */
export const BIG_MANA_RULESET: Ruleset = {
  ...DEFAULT_RULESET,
  startingMana: 10,
  maxMana: 10,
};

export function makeContext(): EngineContext {
  return { content: createTestRegistry() };
}

export interface FreshMatchOptions {
  seed?: string;
  deckP1?: string[];
  deckP2?: string[];
  ruleset?: Ruleset;
  matchId?: string;
}

const BASE_TEST_SEED = "test-seed";
const MAX_SEED_SEARCH_ATTEMPTS = 200;

function buildMatch(ctx: EngineContext, seed: string, opts: FreshMatchOptions) {
  // Default decks size themselves to the ruleset actually in play, so a
  // test that only overrides `ruleset.deckSize` (e.g. to force an empty
  // deck) doesn't have to also remember to resize `deckP1`/`deckP2`.
  const deckSize = opts.ruleset?.deckSize ?? DEFAULT_RULESET.deckSize;
  return createMatch(
    {
      matchId: opts.matchId ?? "test-match",
      seed,
      ruleset: opts.ruleset,
      players: [
        { id: P1, deck: opts.deckP1 ?? repeatedDeck("vanilla-2-2", deckSize) },
        { id: P2, deck: opts.deckP2 ?? repeatedDeck("vanilla-2-2", deckSize) },
      ],
    },
    ctx,
  );
}

/**
 * Builds a match. When `opts.seed` is omitted, deterministically searches a
 * fixed sequence of derived seeds (`test-seed-0`, `test-seed-1`, ...) for one
 * whose coin flip lands on P1, so every mechanic test below can assume "P1
 * acts first" without caring about the coin flip itself — that's covered on
 * its own merits in rngDeterminism.test.ts. Passing an explicit `seed` skips
 * the search and uses it as-is (used by tests that care about the raw coin
 * flip / shuffle output).
 */
export function freshMatch(opts: FreshMatchOptions = {}): {
  ctx: EngineContext;
  state: MatchState;
  events: MatchEvent[];
} {
  const ctx = makeContext();

  if (opts.seed !== undefined) {
    const { state, events } = buildMatch(ctx, opts.seed, opts);
    return { ctx, state, events };
  }

  for (let attempt = 0; attempt < MAX_SEED_SEARCH_ATTEMPTS; attempt++) {
    const seed = `${BASE_TEST_SEED}-${attempt}`;
    const { state, events } = buildMatch(ctx, seed, opts);
    if (state.activePlayerId === P1) return { ctx, state, events };
  }
  throw new Error(
    `test harness: could not find a seed making "${P1}" go first within ${MAX_SEED_SEARCH_ATTEMPTS} attempts`,
  );
}

/** Runs Mulligan(keep-all) for both players so the match lands in the main
 * phase. Throws if either mulligan is rejected (a bug, not a test case). */
export function mulliganKeepAllBoth(
  state: MatchState,
  ctx: EngineContext,
): { state: MatchState; events: MatchEvent[] } {
  let s = state;
  const events: MatchEvent[] = [];
  for (const playerId of Object.keys(s.players)) {
    const hand = s.players[playerId]!.zones.hand.map((c) => c.instanceId);
    const result = applyCommand(
      s,
      { type: "Mulligan", playerId, keepInstanceIds: hand },
      ctx,
    );
    if (!result.ok) {
      throw new Error(
        `fixture setup: mulligan failed: ${result.error.message}`,
      );
    }
    s = result.state;
    events.push(...result.events);
  }
  return { state: s, events };
}

/** A match already past mulligan (both players kept everything), ready for
 * PlayCard/Attack/EndTurn commands. `state.activePlayerId` is guaranteed to
 * be P1 unless an explicit `seed` was passed (see `freshMatch`). */
export function freshMainPhaseMatch(opts: FreshMatchOptions = {}): {
  ctx: EngineContext;
  state: MatchState;
} {
  const { ctx, state } = freshMatch(opts);
  const { state: mainState } = mulliganKeepAllBoth(state, ctx);
  return { ctx, state: mainState };
}

/**
 * Plays one card from P1's hand during P1's turn 1, ends P1's turn, plays
 * one card from P2's hand during P2's turn 2, then ends P2's turn — landing
 * back on P1's turn 3 with one minion each on board. P1's minion has had a
 * full round pass (summoning sickness cleared, ready to attack); P2's is
 * still summoning-sick (irrelevant for tests where P2's minion is only ever
 * the target). This is the only correct way to get "one minion per side"
 * from a fresh main-phase match: PlayCard requires
 * `state.activePlayerId === playerId`, so P2 can never act mid-P1-turn.
 */
export function setUpOneMinionEach(
  ctx: EngineContext,
  state: MatchState,
  opts: { p1CardIndex?: number; p2CardIndex?: number } = {},
): { state: MatchState; p1InstanceId: string; p2InstanceId: string } {
  const p1Card = state.players[P1]!.zones.hand[opts.p1CardIndex ?? 0]!;
  const r1 = applyCommand(
    state,
    { type: "PlayCard", playerId: P1, instanceId: p1Card.instanceId },
    ctx,
  );
  if (!r1.ok) throw new Error(`setup: P1 PlayCard failed: ${r1.error.message}`);

  const r2 = applyCommand(r1.state, { type: "EndTurn", playerId: P1 }, ctx);
  if (!r2.ok) throw new Error(`setup: EndTurn(P1) failed: ${r2.error.message}`);

  const p2Card = r2.state.players[P2]!.zones.hand[opts.p2CardIndex ?? 0]!;
  const r3 = applyCommand(
    r2.state,
    { type: "PlayCard", playerId: P2, instanceId: p2Card.instanceId },
    ctx,
  );
  if (!r3.ok) throw new Error(`setup: P2 PlayCard failed: ${r3.error.message}`);

  const r4 = applyCommand(r3.state, { type: "EndTurn", playerId: P2 }, ctx);
  if (!r4.ok) throw new Error(`setup: EndTurn(P2) failed: ${r4.error.message}`);

  return {
    state: r4.state,
    p1InstanceId: p1Card.instanceId,
    p2InstanceId: p2Card.instanceId,
  };
}

/** The instanceId of the first card in `playerId`'s hand matching
 * `definitionId`. Throws (a test-setup bug, not a test case) if none. */
export function handInstanceIdFor(
  state: MatchState,
  playerId: PlayerId,
  definitionId: string,
): string {
  const card = state.players[playerId]!.zones.hand.find(
    (c) => c.definitionId === definitionId,
  );
  if (!card) {
    throw new Error(
      `fixture setup: no "${definitionId}" in "${playerId}"'s hand`,
    );
  }
  return card.instanceId;
}

/** Runs PlayCard for `definitionId` out of `playerId`'s hand. Throws on
 * rejection (a test-setup bug, not a test case) — mirrors the other setup
 * helpers in this file. Returns the played instanceId alongside the result
 * so callers don't have to re-derive it. */
export function playCardByDefinition(
  ctx: EngineContext,
  state: MatchState,
  playerId: PlayerId,
  definitionId: string,
  opts: { target?: TargetRef; boardIndex?: number } = {},
): { state: MatchState; events: MatchEvent[]; instanceId: string } {
  const instanceId = handInstanceIdFor(state, playerId, definitionId);
  const result = applyCommand(
    state,
    {
      type: "PlayCard",
      playerId,
      instanceId,
      target: opts.target,
      boardIndex: opts.boardIndex,
    },
    ctx,
  );
  if (!result.ok) {
    throw new Error(
      `fixture setup: PlayCard(${definitionId}) failed: ${result.error.message}`,
    );
  }
  return { state: result.state, events: result.events, instanceId };
}
