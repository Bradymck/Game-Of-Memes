import { describe, it, expect } from "vitest";
import { applyCommand } from "../src/engine";
import { P1, P2, freshMatch } from "./fixtures/harness";

describe("Mulligan", () => {
  it("keeps chosen cards and redraws the rest, holding hand size constant", () => {
    const { ctx, state } = freshMatch();
    const hand = state.players[P1]!.zones.hand;
    const keep = [hand[0]!.instanceId, hand[1]!.instanceId];
    const deckSizeBefore = state.players[P1]!.zones.deck.length;

    const result = applyCommand(
      state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: keep },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const newHand = result.state.players[P1]!.zones.hand;
    expect(newHand).toHaveLength(hand.length);
    expect(newHand.map((c) => c.instanceId)).toEqual(
      expect.arrayContaining(keep),
    );
    // Deck size is unchanged: mulliganed cards go back, then the same count
    // is redrawn.
    expect(result.state.players[P1]!.zones.deck).toHaveLength(deckSizeBefore);
  });

  it("never redraws a card that was just mulliganed away, when the deck has enough cards", () => {
    // Reviewer's repro: the discarded cards used to get shuffled BACK INTO
    // the deck before drawing replacements — so a redraw could hand the
    // player the exact card they just threw away. With a 26-card deck
    // left after discarding a full 4-card hand, drawing 4 replacements
    // from the PRE-discard deck first (then shuffling the discards back
    // in afterward) makes that structurally impossible, not just unlikely.
    const { ctx, state } = freshMatch();
    const discarded = state.players[P1]!.zones.hand.map((c) => c.instanceId);

    const result = applyCommand(
      state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: [] },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const redrawn = result.state.players[P1]!.zones.hand.map(
      (c) => c.instanceId,
    );
    expect(redrawn).toHaveLength(discarded.length);
    for (const id of redrawn) {
      expect(discarded).not.toContain(id);
    }
    // Nothing vanished either — the discarded cards are back in the deck.
    const deckIds = new Set(
      result.state.players[P1]!.zones.deck.map((c) => c.instanceId),
    );
    for (const id of discarded) {
      expect(deckIds.has(id)).toBe(true);
    }
  });

  it("a player with nothing to mulligan still sends the command and flips hasMulliganed", () => {
    const { ctx, state } = freshMatch();
    const hand = state.players[P1]!.zones.hand.map((c) => c.instanceId);

    const result = applyCommand(
      state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: hand },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.state.players[P1]!.hasMulliganed).toBe(true);
    expect(
      result.state.players[P1]!.zones.hand.map((c) => c.instanceId),
    ).toEqual(hand);
    expect(result.events.some((e) => e.type === "CardDrawn")).toBe(false);
  });

  it("keeping every card leaves rngCursor and deck order unchanged (no RNG draws)", () => {
    // Reviewer's repro: `resolveMulligan` called `fisherYates` twice
    // UNCONDITIONALLY — once to draw replacements, once to shuffle the
    // mulliganed cards back in — even when there was nothing to redraw and
    // nothing to shuffle back (a keep-all mulligan, `redrawCount === 0`).
    // That silently advanced the RNG cursor on a no-op mulligan, desyncing
    // every subsequent shuffle/draw in the match from what a keep-all
    // mulligan should produce. This RNG-cursor shift — not any rules
    // change — is the real reason the golden replay fixtures and the AI
    // sim's determinism hash drifted after this fix landed.
    const { ctx, state } = freshMatch();
    const hand = state.players[P1]!.zones.hand.map((c) => c.instanceId);
    const deckBefore = state.players[P1]!.zones.deck.map((c) => c.instanceId);
    const cursorBefore = state.rngCursor;

    const result = applyCommand(
      state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: hand },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.state.rngCursor).toBe(cursorBefore);
    expect(
      result.state.players[P1]!.zones.deck.map((c) => c.instanceId),
    ).toEqual(deckBefore);
  });

  it("stays in the mulligan phase until both players have mulliganed", () => {
    const { ctx, state } = freshMatch();
    const handP1 = state.players[P1]!.zones.hand.map((c) => c.instanceId);
    const r1 = applyCommand(
      state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: handP1 },
      ctx,
    );
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.state.phase).toBe("mulligan");

    const handP2 = r1.state.players[P2]!.zones.hand.map((c) => c.instanceId);
    const r2 = applyCommand(
      r1.state,
      { type: "Mulligan", playerId: P2, keepInstanceIds: handP2 },
      ctx,
    );
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.state.phase).toBe("main");
    expect(r2.events).toContainEqual({
      type: "TurnStarted",
      playerId: r2.state.activePlayerId,
      turnNumber: 1,
    });
  });

  it("rejects a second Mulligan from the same player", () => {
    const { ctx, state } = freshMatch();
    const hand = state.players[P1]!.zones.hand.map((c) => c.instanceId);
    const r1 = applyCommand(
      state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: hand },
      ctx,
    );
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;

    const r2 = applyCommand(
      r1.state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: [] },
      ctx,
    );
    expect(r2).toMatchObject({
      ok: false,
      error: { code: "ALREADY_MULLIGANED" },
    });
  });

  it("rejects keeping an instanceId that isn't in hand", () => {
    const { ctx, state } = freshMatch();
    const result = applyCommand(
      state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: ["not-a-real-card"] },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "INVALID_MULLIGAN_SELECTION" },
    });
  });

  it("rejects Mulligan once the match has moved past the mulligan phase", () => {
    const { ctx, state } = freshMatch();
    const handP1 = state.players[P1]!.zones.hand.map((c) => c.instanceId);
    const handP2 = state.players[P2]!.zones.hand.map((c) => c.instanceId);
    const r1 = applyCommand(
      state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: handP1 },
      ctx,
    );
    if (!r1.ok) throw new Error("setup failed");
    const r2 = applyCommand(
      r1.state,
      { type: "Mulligan", playerId: P2, keepInstanceIds: handP2 },
      ctx,
    );
    if (!r2.ok) throw new Error("setup failed");
    expect(r2.state.phase).toBe("main");

    const late = applyCommand(
      r2.state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: [] },
      ctx,
    );
    expect(late).toMatchObject({ ok: false, error: { code: "WRONG_PHASE" } });
  });
});
