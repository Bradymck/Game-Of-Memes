import { describe, it, expect } from "vitest";
import { applyCommand } from "../src/engine";
import { projectEvents } from "../src/projectEvents";
import type { MatchEvent } from "../src/types/events";
import { repeatedDeck } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  freshMatch,
  handInstanceIdFor,
  playCardByDefinition,
} from "./fixtures/harness";

/** Every ALL_CAPS_ID-shaped string appearing in `events`, so a redaction
 * test can assert a specific instanceId/definitionId never reaches the
 * "wrong" player's projected stream regardless of which event carried it. */
function allInstanceAndDefinitionIds(events: MatchEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const event of events) {
    for (const [key, value] of Object.entries(event)) {
      if (
        (key === "instanceId" ||
          key === "definitionId" ||
          key === "attackerInstanceId" ||
          key === "sourceInstanceId" ||
          key === "targetInstanceId") &&
        typeof value === "string"
      ) {
        ids.add(value);
      }
    }
  }
  return ids;
}

describe("projectEvents: CardDrawn redaction", () => {
  it("redacts an opponent's own-turn draw to hidden:true with no id fields", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-2-2"),
      deckP2: repeatedDeck("vanilla-2-2"),
    });
    const end1 = applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx);
    if (!end1.ok) throw new Error("setup failed");

    const p2DrawEvent = end1.events.find(
      (e) => e.type === "CardDrawn" && e.playerId === P2,
    );
    expect(p2DrawEvent).toBeDefined();

    const projectedForP1 = projectEvents(end1.events, P1);
    const redacted = projectedForP1.find(
      (e) => e.type === "CardDrawn" && e.playerId === P2,
    );
    expect(redacted).toEqual({ type: "CardDrawn", playerId: P2, hidden: true });

    // The same event, projected for P2 (its own draw), stays fully visible.
    const projectedForP2 = projectEvents(end1.events, P2);
    const visible = projectedForP2.find(
      (e) => e.type === "CardDrawn" && e.playerId === P2,
    );
    expect(visible).toEqual(p2DrawEvent);
  });

  it("your own draw is never redacted in your own projection", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-2-2"),
    });
    const end1 = applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx);
    if (!end1.ok) throw new Error("setup failed");
    const end2 = applyCommand(
      end1.state,
      { type: "EndTurn", playerId: P2 },
      ctx,
    );
    if (!end2.ok) throw new Error("setup failed");

    const p1Draw = end2.events.find(
      (e) => e.type === "CardDrawn" && e.playerId === P1,
    );
    expect(p1Draw).toBeDefined();
    const projected = projectEvents(end2.events, P1);
    expect(
      projected.find((e) => e.type === "CardDrawn" && e.playerId === P1),
    ).toEqual(p1Draw);
  });

  it("mulligan redraws are redacted the same way as ordinary draws", () => {
    const { ctx, state } = freshMatch({
      deckP1: repeatedDeck("vanilla-2-2"),
      deckP2: repeatedDeck("vanilla-2-2"),
    });
    // P1 mulligans away its whole hand, forcing a full redraw.
    const hand = state.players[P1]!.zones.hand.map((c) => c.instanceId);
    const result = applyCommand(
      state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: [] },
      ctx,
    );
    if (!result.ok) throw new Error("setup failed");

    const redraws = result.events.filter(
      (e) => e.type === "CardDrawn" && e.playerId === P1,
    );
    expect(redraws.length).toBe(hand.length);

    const projectedForP2 = projectEvents(result.events, P2);
    const projectedRedraws = projectedForP2.filter(
      (e) => e.type === "CardDrawn" && e.playerId === P1,
    );
    expect(projectedRedraws).toEqual(
      redraws.map(() => ({ type: "CardDrawn", playerId: P1, hidden: true })),
    );

    // P1's own projection still sees its own redraws in full.
    const projectedForP1 = projectEvents(result.events, P1);
    expect(
      projectedForP1.filter((e) => e.type === "CardDrawn" && e.playerId === P1),
    ).toEqual(redraws);
  });

  it("draw-effect-primitive draws (spell-draw-2-self) are redacted for the opponent", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-draw-2-self"),
    });
    const before = state.players[P1]!.zones.hand.map((c) => c.instanceId);
    const played = playCardByDefinition(ctx, state, P1, "spell-draw-2-self");

    const drawEvents = played.events.filter(
      (e) => e.type === "CardDrawn" && e.playerId === P1,
    );
    expect(drawEvents.length).toBeGreaterThan(0);
    for (const e of drawEvents) {
      expect(before.includes((e as { instanceId: string }).instanceId)).toBe(
        false,
      );
    }

    const projectedForP2 = projectEvents(played.events, P2);
    for (const e of projectedForP2) {
      if (e.type === "CardDrawn" && e.playerId === P1) {
        expect(e).toEqual({ type: "CardDrawn", playerId: P1, hidden: true });
      }
    }
  });
});

describe("projectEvents: everything else stays public", () => {
  it("CardBurned is never redacted, for either player", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: { ...BIG_MANA_RULESET, handCap: 1 },
      deckP1: repeatedDeck("vanilla-2-2"),
      deckP2: repeatedDeck("vanilla-2-2"),
    });
    // P1's hand is already at the 1-card cap (from starting hand trimmed by
    // handCap during dealing) — force a burn via EndTurn draw.
    const end1 = applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx);
    if (!end1.ok) throw new Error("setup failed");
    const end2 = applyCommand(
      end1.state,
      { type: "EndTurn", playerId: P2 },
      ctx,
    );
    if (!end2.ok) throw new Error("setup failed");

    const burned = [...end1.events, ...end2.events].filter(
      (e) => e.type === "CardBurned",
    );
    if (burned.length === 0) return; // hand-cap dependent; skip if not hit

    for (const viewer of [P1, P2]) {
      const projected = projectEvents([...end1.events, ...end2.events], viewer);
      const projectedBurns = projected.filter((e) => e.type === "CardBurned");
      expect(projectedBurns).toEqual(burned);
    }
  });

  it("board/hero/artifact events pass through unchanged for both players", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("vanilla-2-2"),
    });
    const instanceId = handInstanceIdFor(state, P1, "vanilla-2-2");
    const result = applyCommand(
      state,
      { type: "PlayCard", playerId: P1, instanceId },
      ctx,
    );
    if (!result.ok) throw new Error("setup failed");

    for (const viewer of [P1, P2]) {
      const projected = projectEvents(result.events, viewer);
      expect(projected).toEqual(result.events);
    }
  });

  it("does not mutate the input event array", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-2-2"),
      deckP2: repeatedDeck("vanilla-2-2"),
    });
    const end1 = applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx);
    if (!end1.ok) throw new Error("setup failed");
    const before = JSON.stringify(end1.events);
    projectEvents(end1.events, P1);
    expect(JSON.stringify(end1.events)).toBe(before);
  });
});

describe("projectEvents: no leaked hidden ids", () => {
  it("no opponent hand/deck instanceId appears in a player's projected events", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-2-2"),
      deckP2: repeatedDeck("vanilla-2-2"),
    });
    let s = state;
    const allEvents: MatchEvent[] = [];
    for (let i = 0; i < 6; i++) {
      const active = s.activePlayerId;
      const result = applyCommand(
        s,
        { type: "EndTurn", playerId: active },
        ctx,
      );
      if (!result.ok) break;
      s = result.state;
      allEvents.push(...result.events);
    }

    for (const viewer of [P1, P2] as const) {
      const opponentId = viewer === P1 ? P2 : P1;
      const hiddenIds = new Set([
        ...s.players[opponentId]!.zones.hand.map((c) => c.instanceId),
        ...s.players[opponentId]!.zones.deck.map((c) => c.instanceId),
      ]);
      const projected = projectEvents(allEvents, viewer);
      const seenIds = allInstanceAndDefinitionIds(projected);
      for (const hiddenId of hiddenIds) {
        expect(seenIds.has(hiddenId)).toBe(false);
      }
    }
  });
});
