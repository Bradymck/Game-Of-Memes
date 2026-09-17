import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  DEFAULT_RULESET,
  createRng,
  fisherYates,
  type Command,
} from "@gom/engine";
import { getPolicy } from "@gom/ai";
import { createRegistry, STARTER_SET } from "@gom/content";
import { useLocalMatch } from "../useLocalMatch";
import { HUMAN_PLAYER_ID } from "../localMatch";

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

const PLAYER_DECK = starterDeck("use-local-match-test-player-deck");
const AI_DECK = starterDeck("use-local-match-test-ai-deck");
const FIXED_SEED = "use-local-match-fixture-seed-1";
const DRIVE_ITERATION_CAP = 200;

describe("useLocalMatch — client-side animation gating (finding 1)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses submit() while the animation queue is still resolving, WITHOUT the command ever reaching the authoritative match", async () => {
    const { result } = renderHook(() =>
      useLocalMatch({
        playerDeck: PLAYER_DECK,
        aiDeck: AI_DECK,
        registry,
        difficulty: "hard",
        seed: FIXED_SEED,
      }),
    );

    // The match itself is built synchronously inside the mount effect,
    // which `renderHook` already flushed (wrapped in `act`) before
    // returning. But even a step with NO real-time animation (e.g. the
    // bare `MatchStarted` step logged at creation) still leaves
    // `resolving: true` for exactly one microtask — `drain()`'s `await
    // playEvent(...)` always yields once, even when `playEvent` itself
    // awaited nothing — so this flushes that first, using fake timers'
    // own async flush (safe here since nothing is real-timer-dependent
    // yet) rather than asserting on a still-settling microtask.
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(result.current.ready).toBe(true);

    const policy = getPolicy("hard");
    const rng = createRng(`${FIXED_SEED}-driver`, 0);

    // Drive one command at a time, fully draining the animation queue
    // after each one (so `view` stays in sync with the authoritative
    // state the policy reasons about), UNTIL a submit leaves the queue
    // mid-animation — i.e. `animation.resolving` is still true once the
    // submit's own synchronous work is done. That's the exact window
    // finding 1 is about: a real player's click here would be evaluated
    // against a board frame they haven't seen yet.
    let reachedMidAnimation = false;
    for (let i = 0; i < DRIVE_ITERATION_CAP; i++) {
      if (result.current.view?.phase === "gameOver") {
        throw new Error(
          "test setup: match finished before ever leaving the animation queue mid-drain",
        );
      }
      const legal = result.current.legalCommands;
      if (legal.length === 0) {
        throw new Error(
          "test setup: no legal commands available to drive with",
        );
      }
      const command = policy(result.current.view!, legal, rng);

      let outcome!: ReturnType<typeof result.current.submit>;
      act(() => {
        outcome = result.current.submit(command);
      });
      if (!outcome.ok) {
        throw new Error(
          `test driver: submit rejected a command legalCommands itself returned: ${outcome.error.message}`,
        );
      }

      if (result.current.animation?.resolving) {
        reachedMidAnimation = true;
        break;
      }

      // Fully drain before the next iteration so the next policy decision
      // is made against a `view` that matches `legalCommands` again.
      await act(async () => {
        await vi.runAllTimersAsync();
      });
    }

    expect(reachedMidAnimation).toBe(true);

    // The authoritative match has already advanced (LocalMatch.submit runs
    // synchronously) — capture its current legal commands as a fingerprint
    // of "the authoritative state right now".
    const legalCommandsBefore = JSON.stringify(result.current.legalCommands);

    let blocked!: ReturnType<typeof result.current.submit>;
    act(() => {
      blocked = result.current.submit({
        type: "EndTurn",
        playerId: HUMAN_PLAYER_ID,
      } satisfies Command);
    });

    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error.code).toBe("ANIMATING");
    }
    // Proof the command never reached LocalMatch.submit: the authoritative
    // state (and therefore what legalCommands reports) is byte-identical
    // to before this call — nothing advanced.
    expect(JSON.stringify(result.current.legalCommands)).toBe(
      legalCommandsBefore,
    );
  });
});
