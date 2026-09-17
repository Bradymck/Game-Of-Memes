import { describe, expect, it } from "vitest";
import {
  applyCommand,
  createMatch,
  createRng,
  fisherYates,
  view,
  DEFAULT_RULESET,
} from "@gom/engine";
import type { Command, PlayerView } from "@gom/engine";
import { getPolicy } from "@gom/ai";
import { createRegistry, STARTER_SET } from "@gom/content";
import {
  AI_PLAYER_ID,
  HUMAN_PLAYER_ID,
  createLocalMatch,
  type LocalMatch,
} from "../localMatch";

const registry = createRegistry(STARTER_SET);

function starterDeck(seed: string): string[] {
  const pool: string[] = [];
  for (const def of STARTER_SET) {
    const cap = def.rarity === "Legendary" || def.rarity === "Mythic" ? 1 : 2;
    for (let i = 0; i < cap; i++) pool.push(def.id);
  }
  return fisherYates(pool, createRng(seed, 0)).slice(
    0,
    DEFAULT_RULESET.deckSize,
  );
}

const PLAYER_DECK = starterDeck("local-match-test-player-deck");
const AI_DECK = starterDeck("local-match-test-ai-deck");
const FIXED_SEED = "local-match-fixture-seed-1";
const HUMAN_DRIVE_LIMIT = 500;

/**
 * Drives the human seat's side of a `LocalMatch` to completion via the
 * public `submit()` API, using the same "hard" `AIPolicy` the AI seat is
 * driven by internally — a scripted stand-in for a real player's clicks,
 * so this test exercises the real `submit()`/`getLegalCommands()` contract
 * rather than reaching past it. The AI seat itself is never touched here;
 * `createLocalMatch` drives it entirely on its own.
 */
function driveHumanSeatToCompletion(match: LocalMatch): void {
  const humanPolicy = getPolicy("hard");
  const humanRng = createRng(`${FIXED_SEED}-human-driver`, 0);
  for (let i = 0; i < HUMAN_DRIVE_LIMIT; i++) {
    if (match.getView().phase === "gameOver") return;
    const legal = match.getLegalCommands();
    if (legal.length === 0) return;
    const command = humanPolicy(match.getView(), legal, humanRng);
    const result = match.submit(command);
    if (!result.ok) {
      throw new Error(
        `test driver: submit rejected a command getLegalCommands() itself returned: ${result.error.message}`,
      );
    }
  }
  throw new Error("test driver: match did not finish within the drive limit");
}

function freshMatch(
  overrides: Partial<Parameters<typeof createLocalMatch>[0]> = {},
) {
  return createLocalMatch({
    playerDeck: PLAYER_DECK,
    aiDeck: AI_DECK,
    registry,
    difficulty: "hard",
    seed: FIXED_SEED,
    ...overrides,
  });
}

describe("createLocalMatch", () => {
  it("plays a full match to completion against the hard AI using the starter set", () => {
    const match = freshMatch();

    driveHumanSeatToCompletion(match);

    const finalView = match.getView();
    expect(finalView.phase).toBe("gameOver");
    expect(finalView.winnerId).not.toBeNull();
    expect(match.replayLog().length).toBeGreaterThan(0);
  });

  it("delivers events to subscribers in order, exactly once per applied command", () => {
    const match = freshMatch();

    const received: { view: PlayerView; events: unknown[] }[] = [];
    const unsubscribe = match.subscribe((v, events) => {
      received.push({ view: v, events });
    });

    driveHumanSeatToCompletion(match);

    // +1 for the match-creation step (plus any AI mulligan/first-turn
    // commands it triggered before this test ever subscribed — all
    // replayed to this listener up front, per `subscribe`'s contract).
    expect(received.length).toBe(1 + match.replayLog().length);

    // Turn numbers never go backwards across the recorded sequence — the
    // one ordering property every `PlayerView` snapshot must satisfy
    // regardless of which cards were drawn/played.
    for (let i = 1; i < received.length; i++) {
      expect(received[i]!.view.turnNumber).toBeGreaterThanOrEqual(
        received[i - 1]!.view.turnNumber,
      );
    }

    unsubscribe();
  });

  it("returns ok:false and emits nothing for an illegal command", () => {
    const match = freshMatch();

    let calls = 0;
    match.subscribe(() => {
      calls += 1;
    });
    const callsAfterSubscribe = calls;

    // EndTurn is never legal during the mulligan phase.
    const illegal: Command = { type: "EndTurn", playerId: HUMAN_PLAYER_ID };
    const result = match.submit(illegal);

    expect(result.ok).toBe(false);
    expect(calls).toBe(callsAfterSubscribe);
  });

  it("replays deterministically: seed + replayLog() reproduce the same final view", () => {
    const match = freshMatch();

    driveHumanSeatToCompletion(match);

    const finalView = match.getView();
    const replay = match.replayLog();
    expect(match.seed).toBe(FIXED_SEED);

    const ctx = { content: registry };
    let state = createMatch(
      {
        matchId: `local-${match.seed}`,
        seed: match.seed,
        ruleset: DEFAULT_RULESET,
        players: [
          { id: HUMAN_PLAYER_ID, deck: PLAYER_DECK },
          { id: AI_PLAYER_ID, deck: AI_DECK },
        ],
      },
      ctx,
    ).state;

    for (const command of replay) {
      const result = applyCommand(state, command, ctx);
      if (!result.ok) {
        throw new Error(
          `replay: "${command.type}" was rejected on replay: ${result.error.message}`,
        );
      }
      state = result.state;
    }

    expect(view(state, HUMAN_PLAYER_ID, ctx)).toEqual(finalView);
  });

  it("generates a seed via crypto.getRandomValues when none is supplied", () => {
    const match = createLocalMatch({
      playerDeck: PLAYER_DECK,
      aiDeck: AI_DECK,
      registry,
      difficulty: "easy",
    });
    expect(match.seed).toMatch(/^[0-9a-f]{32}$/);
  });

  it("hides debugState() unless debug:true is passed", () => {
    const withoutDebug = freshMatch({ difficulty: "easy" });
    expect(withoutDebug.debugState()).toBeUndefined();

    const withDebug = freshMatch({ difficulty: "easy", debug: true });
    expect(withDebug.debugState()?.matchId).toBe(`local-${FIXED_SEED}`);
  });
});
