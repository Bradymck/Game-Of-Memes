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

describe("useLocalMatch — mount-effect cleanup disposes the CURRENT instance (finding N1)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** `push()` (see `animationQueue.ts`) synchronously registers the real
   * `setTimeout` for a step's FIRST wait-worthy event only once its async
   * `drain()` loop's execution actually reaches that event — which, for
   * the very first step logged at match creation (`[MatchStarted,
   * TurnStarted, ...]`), is one event later, i.e. one microtask tick after
   * `push()` itself returns (`MatchStarted` has no transient effect, so
   * `drain()`'s `await playEvent(MatchStarted, ...)` resolves and hands
   * control back after exactly one queued microtask). Flushing a handful
   * of microtask ticks — WITHOUT advancing the fake-timer clock, which
   * would fire the real timer instead of merely proving it exists — makes
   * that registration observable without depending on the exact tick
   * count, which is an implementation detail of `drain()`'s event loop,
   * not of this test. */
  async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
  }

  it("clears the restarted match's own pending animation timer on unmount, not just the original mount instance's", async () => {
    // Mulligan disabled so match creation itself fires a `TurnStarted`
    // event synchronously — the one event type with a real `setTimeout`-
    // backed animation delay (see `animationQueue.ts`'s `playEvent`) that's
    // guaranteed to be pending immediately after `buildInstance` runs, on
    // BOTH the initial mount and every `restart()`, with no need to drive
    // any gameplay through the policy/legalCommands machinery above.
    const ruleset = { ...DEFAULT_RULESET, mulliganEnabled: false };
    const options = {
      playerDeck: PLAYER_DECK,
      aiDeck: AI_DECK,
      registry,
      difficulty: "hard" as const,
      seed: FIXED_SEED,
      ruleset,
    };

    const { result, unmount } = renderHook(() => useLocalMatch(options));
    await act(flushMicrotasks);

    // Mount's own TurnStarted step leaves exactly one real timer pending
    // (the turn-banner hold) — never advanced, so it stays pending.
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    await act(async () => {
      result.current.restart(options);
      await flushMicrotasks();
    });

    // `restart()` disposes the mount instance's queue (clearing its timer)
    // and starts a fresh one for the restarted match — a new pending timer
    // for the SAME reason as above.
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    act(() => {
      unmount();
    });

    // The instance alive at unmount is the RESTARTED one. Before this fix,
    // the mount effect's cleanup closed over the ORIGINAL mount-time
    // instance (already disposed by `restart()`) instead of reading
    // `instanceRef.current`, so the restarted instance's own timer/
    // subscription was never disposed here and this would still report a
    // pending timer.
    expect(vi.getTimerCount()).toBe(0);
  });
});
