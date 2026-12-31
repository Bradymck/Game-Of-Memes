import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { applyCommand, createMatch, legalCommands } from "../src/engine";
import { hashState } from "../src/serialize";
import { replay } from "../src/sim/replay";
import {
  allKnownInstanceIds,
  checkStepInvariants,
} from "../src/sim/invariants";
import { DEFAULT_RULESET } from "../src/constants";
import type { Command } from "../src/types/commands";
import type { MatchState } from "../src/types/state";
import { cycledDeck, TEST_DEFINITIONS } from "./fixtures/content";
import { makeContext } from "./fixtures/harness";

const P1 = "p1";
const P2 = "p2";

/**
 * Deep-freezes `value` (and everything reachable from it) so any accidental
 * mutation anywhere in `applyCommand`'s call graph throws immediately —
 * the "immutability" invariant. This freezes the REAL state object we're
 * about to hand to `applyCommand` (not a separate clone), so a mutation
 * attempt on the actual argument throws right away. Already-frozen
 * subtrees (very common here: `rules/zones.ts::updatePlayer` reuses the
 * untouched player's object by reference every call) short-circuit
 * immediately, so refreezing the same state repeatedly across steps stays
 * cheap.
 *
 * Kept local to this test (not part of `src/sim/invariants.ts`): it's a
 * fast-check-specific mutation-testing trick, not a "does this state
 * satisfy invariant X" check the headless sim would also want to run.
 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

describe("engine invariants over random legal playthroughs", () => {
  it("holds every listed invariant after each step of a random legal command sequence", () => {
    const ctx = makeContext();
    const defIds = TEST_DEFINITIONS.map((d) => d.id);
    const deckSize = DEFAULT_RULESET.deckSize;

    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }),
        fc.array(fc.nat(1000), { minLength: 5, maxLength: 60 }),
        (seed, picks) => {
          const createInput = {
            matchId: "invariants-match",
            seed,
            players: [
              { id: P1, deck: cycledDeck(defIds, deckSize) },
              { id: P2, deck: cycledDeck(defIds, deckSize) },
            ] as [
              { id: string; deck: string[] },
              { id: string; deck: string[] },
            ],
          };

          const created = createMatch(createInput, ctx);
          let state = created.state;
          const knownIds = allKnownInstanceIds(state);
          const appliedCommands: Command[] = [];

          for (const pick of picks) {
            if (state.phase === "gameOver") break;

            const pool = [
              ...legalCommands(state, P1, ctx),
              ...legalCommands(state, P2, ctx),
            ];
            if (pool.length === 0) break;
            const command = pool[pick % pool.length]!;

            // --- immutability: freeze the real state, then apply -----------
            deepFreeze(state);
            const result = applyCommand(state, command, ctx);

            expect(result.ok).toBe(true);
            if (!result.ok) break;
            appliedCommands.push(command);
            const nextState: MatchState = result.state;

            // --- every stage-3 invariant, via the shared checker ------------
            // (mana/board/hand caps, exactly-one-zone + no vanish, hero
            // health only via named events, MatchEnded iff hero <= 0 or
            // concede, no hidden-info leak through view()/projectEvents()).
            // `sim/aiVsAi.ts`'s headless AI-vs-AI harness runs this exact
            // same function — one implementation, not two drifting copies.
            const violations = checkStepInvariants(
              state,
              nextState,
              result.events,
              ctx,
              knownIds,
            );
            expect(violations).toEqual([]);

            state = nextState;
          }

          // --- determinism: replaying the same seed + the exact command
          // log actually applied above yields the same canonical hash,
          // via the real (separately-tested) `replay()` fold.
          const replayed = replay(createInput, appliedCommands, ctx);
          expect(replayed.ok).toBe(true);
          if (replayed.ok) {
            expect(replayed.hash).toBe(hashState(state));
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
