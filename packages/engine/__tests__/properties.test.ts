import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { applyCommand, createMatch, legalCommands } from "../src/engine";
import { DEFAULT_RULESET } from "../src/constants";
import { fisherYates, createRng } from "../src/rng";
import {
  createTestRegistry,
  cycledDeck,
  TEST_DEFINITIONS,
} from "./fixtures/content";

describe("property: fisherYates", () => {
  it("never adds, drops, or duplicates elements", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer()),
        fc.string({ minLength: 1, maxLength: 20 }),
        (arr, seed) => {
          const rng = createRng(seed, 0);
          const shuffled = fisherYates(arr, rng);
          expect(shuffled).toHaveLength(arr.length);
          expect([...shuffled].sort((a, b) => a - b)).toEqual(
            [...arr].sort((a, b) => a - b),
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("property: random legal playthroughs respect ruleset invariants", () => {
  it("keeps mana/board/hand within bounds and only ends the match on lethal or concede", () => {
    const ctx = { content: createTestRegistry() };
    const defIds = TEST_DEFINITIONS.map((d) => d.id);

    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }),
        fc.array(fc.nat(1000), { minLength: 5, maxLength: 60 }),
        (seed, picks) => {
          const { state: initial } = createMatch(
            {
              matchId: "prop-match",
              seed,
              players: [
                {
                  id: "p1",
                  deck: cycledDeck(defIds, DEFAULT_RULESET.deckSize),
                },
                {
                  id: "p2",
                  deck: cycledDeck(defIds, DEFAULT_RULESET.deckSize),
                },
              ],
            },
            ctx,
          );

          let state = initial;
          for (const pick of picks) {
            if (state.phase === "gameOver") break;

            const pool = [
              ...legalCommands(state, "p1", ctx),
              ...legalCommands(state, "p2", ctx),
            ];
            if (pool.length === 0) break;

            const command = pool[pick % pool.length]!;
            const result = applyCommand(state, command, ctx);
            expect(result.ok).toBe(true);
            if (!result.ok) break;
            state = result.state;

            for (const playerId of Object.keys(state.players)) {
              const player = state.players[playerId]!;
              expect(player.mana).toBeGreaterThanOrEqual(0);
              expect(player.mana).toBeLessThanOrEqual(player.maxMana);
              expect(player.maxMana).toBeLessThanOrEqual(state.ruleset.maxMana);
              expect(player.zones.board.length).toBeLessThanOrEqual(
                state.ruleset.boardCap,
              );
              expect(player.zones.hand.length).toBeLessThanOrEqual(
                state.ruleset.handCap,
              );
            }

            if (state.phase === "gameOver") {
              const aHeroIsDead = Object.values(state.players).some(
                (p) => p.heroHealth <= 0,
              );
              // Either a hero died (hero_death) or someone conceded — both
              // are legal ways for `pool` to have produced a match-ending
              // command; either way there must be a winner or it was a
              // concede (a concede always assigns a winnerId too).
              expect(aHeroIsDead || state.winnerId !== null).toBe(true);
            }
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
