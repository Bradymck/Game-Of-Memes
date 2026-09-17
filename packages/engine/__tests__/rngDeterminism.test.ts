import { describe, it, expect } from "vitest";
import { createRng } from "../src/rng";
import { createMatch } from "../src/engine";
import { cycledDeck } from "./fixtures/content";
import { makeContext, P1, P2 } from "./fixtures/harness";

function draws(seed: string, cursor: number, count: number): number[] {
  const rng = createRng(seed, cursor);
  return Array.from({ length: count }, () => rng.next());
}

describe("createRng determinism", () => {
  it("the same seed and cursor always produce the same sequence", () => {
    expect(draws("alpha", 0, 20)).toEqual(draws("alpha", 0, 20));
  });

  it("different seeds produce different sequences", () => {
    expect(draws("alpha", 0, 20)).not.toEqual(draws("beta", 0, 20));
  });

  it("cursor fast-forward is equivalent to having already drawn that many times", () => {
    const continuous = createRng("gamma", 0);
    for (let i = 0; i < 7; i++) continuous.next();
    const continuedValue = continuous.next();

    const resumed = createRng("gamma", 7);
    const resumedValue = resumed.next();

    expect(resumedValue).toBe(continuedValue);
  });

  it("exposes a cursor that counts total draws made", () => {
    const rng = createRng("delta", 3);
    expect(rng.cursor).toBe(3);
    rng.next();
    rng.next();
    expect(rng.cursor).toBe(5);
  });
});

describe("createMatch determinism via seed", () => {
  const DEFS = [
    "vanilla-1-1",
    "vanilla-2-2",
    "vanilla-3-3",
    "vanilla-4-4",
    "vanilla-5-5",
  ];

  function buildTwice(seedA: string, seedB: string) {
    const ctx = makeContext();
    const make = (seed: string) =>
      createMatch(
        {
          matchId: "det-match",
          seed,
          players: [
            { id: P1, deck: cycledDeck(DEFS, 30) },
            { id: P2, deck: cycledDeck(DEFS, 30) },
          ],
        },
        ctx,
      );
    return { a: make(seedA), b: make(seedB) };
  }

  function deckSignature(
    state: ReturnType<typeof createMatch>["state"],
    playerId: string,
  ) {
    const player = state.players[playerId]!;
    return [...player.zones.hand, ...player.zones.deck].map(
      (c) => c.definitionId,
    );
  }

  it("the same seed reproduces the same first player and the same deck order", () => {
    const { a, b } = buildTwice("same-seed", "same-seed");
    expect(a.state.activePlayerId).toBe(b.state.activePlayerId);
    expect(deckSignature(a.state, P1)).toEqual(deckSignature(b.state, P1));
    expect(deckSignature(a.state, P2)).toEqual(deckSignature(b.state, P2));
  });

  it("a different seed produces a different shuffle order", () => {
    const { a, b } = buildTwice("seed-one", "seed-two");
    // Comparing the full shuffle order (not just the coin flip, which is a
    // 50/50 binary outcome and would make this assertion flaky) — with 30
    // cards across 5 distinct definitions, an identical permutation from a
    // different seed is astronomically unlikely.
    expect(deckSignature(a.state, P1)).not.toEqual(deckSignature(b.state, P1));
  });
});
