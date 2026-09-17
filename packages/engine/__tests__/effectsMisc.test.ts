import { describe, it, expect } from "vitest";
import { resolveEffects } from "../src/effects/resolveQueue";
import type { QueuedEffect } from "../src/types/effects";
import { repeatedDeck } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  playCardByDefinition,
} from "./fixtures/harness";

describe("resolveEffects immutability", () => {
  it("never mutates the input state, whatever the queue contains", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("vanilla-2-2"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "vanilla-2-2",
    );
    const before = structuredClone(state);

    const queue: QueuedEffect[] = [
      {
        effect: {
          kind: "buff",
          selector: { kind: "chosen" },
          attack: 1,
          health: 1,
        },
        sourceInstanceId: instanceId,
        controllerId: P1,
        chosenTarget: { kind: "minion", instanceId },
      },
      {
        effect: {
          kind: "dealDamage",
          selector: { kind: "heroOpponent" },
          amount: 5,
        },
        sourceInstanceId: instanceId,
        controllerId: P1,
      },
      {
        effect: {
          kind: "summon",
          side: "self",
          definitionId: "token-1-1",
          count: 1,
        },
        sourceInstanceId: instanceId,
        controllerId: P1,
      },
    ];

    const result = resolveEffects(state, queue, ctx);
    expect(state).toEqual(before);
    expect(result.state).not.toBe(state);
  });
});

describe("hero death mid-queue drains the queue", () => {
  it("stops processing and discards remaining queued effects once a hero dies", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("vanilla-2-2"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "vanilla-2-2",
    );

    const queue: QueuedEffect[] = [
      {
        // Lethal — P2's hero starts at 30.
        effect: {
          kind: "dealDamage",
          selector: { kind: "heroOpponent" },
          amount: 30,
        },
        sourceInstanceId: instanceId,
        controllerId: P1,
      },
      {
        // Would grant Windfury to P1's minion if it ran — it must not.
        effect: {
          kind: "grantKeyword",
          selector: { kind: "chosen" },
          keyword: "Windfury",
        },
        sourceInstanceId: instanceId,
        controllerId: P1,
        chosenTarget: { kind: "minion", instanceId },
      },
      {
        // Would draw a card for P1 if it ran — it must not.
        effect: { kind: "draw", side: "self", amount: 1 },
        sourceInstanceId: instanceId,
        controllerId: P1,
      },
    ];

    const before = state.players[P1]!.zones.hand.length;
    const result = resolveEffects(state, queue, ctx);

    expect(result.state.phase).toBe("gameOver");
    expect(result.state.winnerId).toBe(P1);
    expect(result.events).toContainEqual({
      type: "MatchEnded",
      reason: "hero_death",
      winnerId: P1,
    });

    const card = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(card.keywords).not.toContain("Windfury");
    expect(result.events.some((e) => e.type === "KeywordGranted")).toBe(false);
    expect(result.state.players[P1]!.zones.hand.length).toBe(before);
    expect(result.events.some((e) => e.type === "CardDrawn")).toBe(false);
  });
});
