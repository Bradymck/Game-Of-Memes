import { describe, it, expect } from "vitest";
import { applyCommand } from "../src/engine";
import { resolveEffects } from "../src/effects/resolveQueue";
import { DEFAULT_RULESET } from "../src/constants";
import { repeatedDeck } from "./fixtures/content";
import {
  P1,
  P2,
  freshMainPhaseMatch,
  playCardByDefinition,
} from "./fixtures/harness";

describe("Fatigue", () => {
  it("escalates damage 1, 2, 3... per player and reports it via FatigueDamage events", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: { ...DEFAULT_RULESET, deckSize: 4, startingHandSize: 4 },
    });
    expect(state.players[P2]!.zones.deck).toHaveLength(0);

    // Fatigue counters are per-player. Alternating EndTurn(P1)/EndTurn(P2)
    // draws for the OTHER player each time, so with both decks empty the
    // sequence of fatigue hits is P2, P1, P2, P1 — each escalating
    // independently: [1, 1, 2, 2], not a single shared [1, 2, 3, 4] counter.
    let s = state;
    const hits: { playerId: string; amount: number }[] = [];
    let activePlayer = P1;
    for (let i = 0; i < 4; i++) {
      const result = applyCommand(
        s,
        { type: "EndTurn", playerId: activePlayer },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      s = result.state;
      activePlayer = s.activePlayerId;
      const fatigueEvent = result.events.find(
        (e) => e.type === "FatigueDamage",
      );
      expect(fatigueEvent).toBeDefined();
      if (fatigueEvent && fatigueEvent.type === "FatigueDamage") {
        hits.push({
          playerId: fatigueEvent.playerId,
          amount: fatigueEvent.amount,
        });
      }
    }
    expect(hits).toEqual([
      { playerId: P2, amount: 1 },
      { playerId: P1, amount: 1 },
      { playerId: P2, amount: 2 },
      { playerId: P1, amount: 2 },
    ]);
  });

  it("fatigue damage can reduce a hero to exactly lethal and end the match", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: {
        ...DEFAULT_RULESET,
        deckSize: 4,
        startingHandSize: 4,
        startingHealth: 3,
      },
    });
    // Turn 2 (P2's first turn): fatigueCounter 1, damage 1 -> health 2.
    const r1 = applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.state.players[P2]!.heroHealth).toBe(2);

    // Turn 3 (P1's second turn) doesn't touch P2. Turn 4 (P2's second turn):
    // fatigueCounter 2, damage 2 -> health 0, lethal.
    const r2 = applyCommand(r1.state, { type: "EndTurn", playerId: P2 }, ctx);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    const r3 = applyCommand(r2.state, { type: "EndTurn", playerId: P1 }, ctx);
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;

    expect(r3.state.players[P2]!.heroHealth).toBe(0);
    expect(r3.state.phase).toBe("gameOver");
    expect(r3.state.winnerId).toBe(P1);
  });
});

describe("Hand cap", () => {
  it("burns a drawn card instead of adding it to hand once hand is at cap", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: { ...DEFAULT_RULESET, handCap: 4, startingHandSize: 4 },
    });
    expect(state.players[P2]!.zones.hand).toHaveLength(4);
    const topOfDeck = state.players[P2]!.zones.deck[0]!;
    const deckSizeBefore = state.players[P2]!.zones.deck.length;

    const result = applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.state.players[P2]!.zones.hand).toHaveLength(4); // unchanged, still at cap
    expect(result.state.players[P2]!.zones.deck).toHaveLength(
      deckSizeBefore - 1,
    );
    expect(
      result.state.players[P2]!.zones.graveyard.some(
        (c) => c.instanceId === topOfDeck.instanceId,
      ),
    ).toBe(true);
    expect(result.events).toContainEqual({
      type: "CardBurned",
      playerId: P2,
      instanceId: topOfDeck.instanceId,
      definitionId: topOfDeck.definitionId,
    });
    expect(
      result.events.some((e) => e.type === "CardDrawn" && e.playerId === P2),
    ).toBe(false);
  });
});

describe("Frozen", () => {
  it("clears at the end of the frozen minion's controller's own turn", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
    });
    const instanceId = state.players[P1]!.zones.hand[0]!.instanceId;
    const played = applyCommand(
      state,
      { type: "PlayCard", playerId: P1, instanceId },
      ctx,
    );
    expect(played.ok).toBe(true);
    if (!played.ok) return;

    // Directly set frozen — nothing in stage 1 grants Freeze yet (that's a
    // stage-2 effect), but the flag and the turn-end clearing rule are part
    // of the CardInstance/turn-rules contract regardless.
    const frozenState = {
      ...played.state,
      players: {
        ...played.state.players,
        [P1]: {
          ...played.state.players[P1]!,
          zones: {
            ...played.state.players[P1]!.zones,
            board: played.state.players[P1]!.zones.board.map((c) =>
              c.instanceId === instanceId ? { ...c, frozen: true } : c,
            ),
          },
        },
      },
    };
    expect(
      frozenState.players[P1]!.zones.board.find(
        (c) => c.instanceId === instanceId,
      )!.frozen,
    ).toBe(true);

    const result = applyCommand(
      frozenState,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const card = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(card.frozen).toBe(false);
  });

  it("applied during its own controller's turn survives that turn's end, clearing only at the end of their NEXT turn", () => {
    // Reviewer's repro: `clearFrozenAtTurnEnd` used to clear every frozen
    // minion of the ending player unconditionally — so freeze applied to
    // one of the active player's OWN minions during their OWN turn
    // expired at the very end of that same turn, before it ever actually
    // restricted anything (a Frozen character already can't act on the
    // turn it was frozen, regardless).
    const { ctx, state: mainState } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
    });
    const played = playCardByDefinition(ctx, mainState, P1, "vanilla-1-1");

    const frozen = resolveEffects(
      played.state,
      [
        {
          effect: { kind: "freeze", selector: { kind: "chosen" } },
          sourceInstanceId: played.instanceId,
          controllerId: P1,
          chosenTarget: { kind: "minion", instanceId: played.instanceId },
        },
      ],
      ctx,
    ).state;
    expect(
      frozen.players[P1]!.zones.board.find(
        (c) => c.instanceId === played.instanceId,
      )!.frozen,
    ).toBe(true);

    // End of the SAME turn it was frozen on: must still be frozen.
    const afterOwnTurnEnds = applyCommand(
      frozen,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    if (!afterOwnTurnEnds.ok) throw new Error(afterOwnTurnEnds.error.message);
    expect(
      afterOwnTurnEnds.state.players[P1]!.zones.board.find(
        (c) => c.instanceId === played.instanceId,
      )!.frozen,
    ).toBe(true);

    // P2's turn coming and going doesn't touch P1's board either.
    const afterP2Turn = applyCommand(
      afterOwnTurnEnds.state,
      { type: "EndTurn", playerId: P2 },
      ctx,
    );
    if (!afterP2Turn.ok) throw new Error(afterP2Turn.error.message);
    expect(
      afterP2Turn.state.players[P1]!.zones.board.find(
        (c) => c.instanceId === played.instanceId,
      )!.frozen,
    ).toBe(true);

    // Only at the end of P1's NEXT own turn does it finally clear.
    const afterNextOwnTurnEnds = applyCommand(
      afterP2Turn.state,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    if (!afterNextOwnTurnEnds.ok) {
      throw new Error(afterNextOwnTurnEnds.error.message);
    }
    expect(
      afterNextOwnTurnEnds.state.players[P1]!.zones.board.find(
        (c) => c.instanceId === played.instanceId,
      )!.frozen,
    ).toBe(false);
  });
});
