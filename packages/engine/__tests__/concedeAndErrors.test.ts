import { describe, it, expect } from "vitest";
import { applyCommand, createMatch } from "../src/engine";
import type { Command } from "../src/types/commands";
import { createTestRegistry, repeatedDeck } from "./fixtures/content";
import {
  P1,
  P2,
  freshMainPhaseMatch,
  freshMatch,
  makeContext,
} from "./fixtures/harness";

describe("Concede", () => {
  it("ends the match immediately with the opponent as winner", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(state, { type: "Concede", playerId: P1 }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.phase).toBe("gameOver");
    expect(result.state.winnerId).toBe(P2);
    expect(result.events).toContainEqual({
      type: "MatchEnded",
      reason: "concede",
      winnerId: P2,
    });
  });

  it("is legal during the mulligan phase too", () => {
    const { ctx, state } = freshMatch();
    const result = applyCommand(state, { type: "Concede", playerId: P2 }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.phase).toBe("gameOver");
    expect(result.state.winnerId).toBe(P1);
  });
});

describe("Immutability", () => {
  it("applyCommand never mutates its input state, legal or illegal, for any command type", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
    });
    const instanceId = state.players[P1]!.zones.hand[0]!.instanceId;

    const commands: Command[] = [
      { type: "PlayCard", playerId: P1, instanceId },
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      { type: "EndTurn", playerId: P1 },
      { type: "Mulligan", playerId: P1, keepInstanceIds: [] },
      { type: "Concede", playerId: P1 },
    ];

    for (const command of commands) {
      const before = structuredClone(state);
      applyCommand(state, command, ctx);
      expect(state).toEqual(before);
    }
  });

  it("createMatch does not mutate the deck-list inputs it's given", () => {
    const ctx = makeContext();
    const deckP1 = repeatedDeck("vanilla-1-1");
    const deckP1Snapshot = structuredClone(deckP1);
    createMatch(
      {
        matchId: "immutable-input",
        seed: "seed",
        players: [
          { id: P1, deck: deckP1 },
          { id: P2, deck: repeatedDeck("vanilla-1-1") },
        ],
      },
      ctx,
    );
    expect(deckP1).toEqual(deckP1Snapshot);
  });
});

describe("Error codes for every illegal command", () => {
  function ctxWithout(id: string) {
    const full = createTestRegistry();
    return {
      content: {
        get: (defId: string) => (defId === id ? undefined : full.get(defId)),
        has: (defId: string) => (defId === id ? false : full.has(defId)),
      },
    };
  }

  it("UNKNOWN_PLAYER for a playerId not in the match", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(
      state,
      { type: "EndTurn", playerId: "ghost" },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "UNKNOWN_PLAYER" },
    });
  });

  it("MATCH_OVER once the match has ended, for every command type", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const ended = applyCommand(state, { type: "Concede", playerId: P1 }, ctx);
    if (!ended.ok) throw new Error("setup failed");

    const commands: Command[] = [
      { type: "EndTurn", playerId: P2 },
      { type: "PlayCard", playerId: P2, instanceId: "whatever" },
      {
        type: "Attack",
        playerId: P2,
        attackerInstanceId: "whatever",
        target: { kind: "hero", playerId: P1 },
      },
      { type: "Mulligan", playerId: P2, keepInstanceIds: [] },
      { type: "Concede", playerId: P2 },
    ];
    for (const command of commands) {
      const result = applyCommand(ended.state, command, ctx);
      expect(result).toMatchObject({
        ok: false,
        error: { code: "MATCH_OVER" },
      });
    }
  });

  it("WRONG_PHASE for PlayCard/Attack/EndTurn during the mulligan phase", () => {
    const { ctx, state } = freshMatch();
    const instanceId = state.players[P1]!.zones.hand[0]!.instanceId;
    expect(
      applyCommand(state, { type: "PlayCard", playerId: P1, instanceId }, ctx),
    ).toMatchObject({ ok: false, error: { code: "WRONG_PHASE" } });
    expect(
      applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx),
    ).toMatchObject({
      ok: false,
      error: { code: "WRONG_PHASE" },
    });
    expect(
      applyCommand(
        state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: instanceId,
          target: { kind: "hero", playerId: P2 },
        },
        ctx,
      ),
    ).toMatchObject({ ok: false, error: { code: "WRONG_PHASE" } });
  });

  it("NOT_YOUR_TURN for EndTurn from the inactive player", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(state, { type: "EndTurn", playerId: P2 }, ctx);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "NOT_YOUR_TURN" },
    });
  });

  it("CARD_NOT_IN_HAND for an instanceId not in the player's hand", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(
      state,
      { type: "PlayCard", playerId: P1, instanceId: "not-a-real-instance" },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "CARD_NOT_IN_HAND" },
    });
  });

  it("UNKNOWN_CARD_DEFINITION when the ctx registry doesn't recognize the card's definitionId", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
    });
    const instanceId = state.players[P1]!.zones.hand[0]!.instanceId;
    const driftedCtx = ctxWithout("vanilla-1-1");
    const result = applyCommand(
      state,
      { type: "PlayCard", playerId: P1, instanceId },
      driftedCtx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "UNKNOWN_CARD_DEFINITION" },
    });
  });

  // Stage 1 asserted UNSUPPORTED_CARD_TYPE here because only Creature was
  // playable. Stage 2 implements Spell/Artifact (see __tests__/spellsAndArtifacts.test.ts
  // for their dedicated coverage), so "test-spell-1" — an effect-less Spell —
  // is now a legal play; this case is folded into that suite. There is no
  // longer a content-reachable way to hit UNSUPPORTED_CARD_TYPE (Creature/
  // Spell/Artifact is exhaustive), so the predicate keeps the code only as a
  // defensive default for a future/unknown CardType.
  it("a Spell is now a legal play (moves to graveyard, no board effect)", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("test-spell-1"),
    });
    const instanceId = state.players[P1]!.zones.hand[0]!.instanceId;
    const result = applyCommand(
      state,
      { type: "PlayCard", playerId: P1, instanceId },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.players[P1]!.zones.board).toHaveLength(0);
    expect(
      result.state.players[P1]!.zones.graveyard.some(
        (c) => c.instanceId === instanceId,
      ),
    ).toBe(true);
  });

  it("INSUFFICIENT_MANA when a card costs more than the player has", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-5-5"),
    });
    const instanceId = state.players[P1]!.zones.hand[0]!.instanceId;
    const result = applyCommand(
      state,
      { type: "PlayCard", playerId: P1, instanceId },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "INSUFFICIENT_MANA" },
    });
  });

  it("ATTACKER_NOT_FOUND for an attackerInstanceId not on the player's board", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(
      state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: "not-on-board",
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "ATTACKER_NOT_FOUND" },
    });
  });

  it("INVALID_TARGET for attacking your own hero", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a3-h3-charge"),
    });
    const instanceId = state.players[P1]!.zones.hand[0]!.instanceId;
    const played = applyCommand(
      state,
      { type: "PlayCard", playerId: P1, instanceId },
      ctx,
    );
    if (!played.ok) throw new Error(played.error.message);
    const result = applyCommand(
      played.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: instanceId,
        target: { kind: "hero", playerId: P1 },
      },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "INVALID_TARGET" },
    });
  });

  it("UNKNOWN_COMMAND for a malformed/foreign command type", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const bogus = { type: "Surrender", playerId: P1 } as unknown as Command;
    const result = applyCommand(state, bogus, ctx);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "UNKNOWN_COMMAND" },
    });
  });
});
