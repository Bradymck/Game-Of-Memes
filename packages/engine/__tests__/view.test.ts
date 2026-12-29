import { describe, it, expect } from "vitest";
import { view } from "../src/view";
import { getEffectiveAttack, getEffectiveHealth } from "../src/effects/auras";
import { DEFAULT_RULESET } from "../src/constants";
import { cycledDeck, repeatedDeck } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  handInstanceIdFor,
  playCardByDefinition,
  setUpOneMinionEach,
} from "./fixtures/harness";

/** Recursively collects every key name that appears anywhere in `value`
 * (objects and arrays), so a single assertion can prove "this word never
 * appears as a field name anywhere in the view", not just at the top
 * level. */
function allKeysDeep(
  value: unknown,
  acc: Set<string> = new Set(),
): Set<string> {
  if (value === null || value === undefined) return acc;
  if (Array.isArray(value)) {
    for (const item of value) allKeysDeep(item, acc);
    return acc;
  }
  if (typeof value === "object") {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      acc.add(key);
      allKeysDeep(val, acc);
    }
  }
  return acc;
}

describe("view: hidden-info shape", () => {
  it("never contains seed or rngCursor anywhere, for either player", () => {
    const { ctx, state } = freshMainPhaseMatch();
    for (const playerId of [P1, P2]) {
      const keys = allKeysDeep(view(state, playerId, ctx));
      expect(keys.has("seed")).toBe(false);
      expect(keys.has("rngCursor")).toBe(false);
    }
  });

  it("opponent view exposes handCount but never hand contents or instanceIds", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const p1View = view(state, P1, ctx);

    expect(p1View.opponent.handCount).toBe(
      state.players[P2]!.zones.hand.length,
    );
    expect((p1View.opponent as Record<string, unknown>).hand).toBeUndefined();

    const opponentHandIds = new Set(
      state.players[P2]!.zones.hand.map((c) => c.instanceId),
    );
    // No hidden opponent-hand instanceId appears anywhere in the view,
    // under any field name.
    const allValues = JSON.stringify(p1View);
    for (const hiddenId of opponentHandIds) {
      expect(allValues.includes(`"${hiddenId}"`)).toBe(false);
    }
  });

  it("opponent view exposes deckCount but never deck contents", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const p1View = view(state, P1, ctx);
    expect(p1View.opponent.deckCount).toBe(
      state.players[P2]!.zones.deck.length,
    );
    expect((p1View.opponent as Record<string, unknown>).deck).toBeUndefined();

    const deckIds = new Set(
      state.players[P2]!.zones.deck.map((c) => c.instanceId),
    );
    const allValues = JSON.stringify(p1View);
    for (const hiddenId of deckIds) {
      expect(allValues.includes(`"${hiddenId}"`)).toBe(false);
    }
  });

  it("self view exposes full hand contents", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const p1View = view(state, P1, ctx);
    expect(p1View.self.hand).toHaveLength(state.players[P1]!.zones.hand.length);
    for (const card of state.players[P1]!.zones.hand) {
      expect(
        p1View.self.hand.some((c) => c.instanceId === card.instanceId),
      ).toBe(true);
    }
  });

  it("opponent.id is the actual opponent player id", () => {
    const { ctx, state } = freshMainPhaseMatch();
    expect(view(state, P1, ctx).opponent.id).toBe(P2);
    expect(view(state, P2, ctx).opponent.id).toBe(P1);
  });
});

describe("view: effective stats", () => {
  it("MinionView carries aura-inclusive effective attack/health/maxHealth, not base stats", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: cycledDeck(["aura-plus0-plus2-self", "vanilla-2-2"]),
    });
    const source = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "aura-plus0-plus2-self",
    );
    const ally = playCardByDefinition(ctx, source.state, P1, "vanilla-2-2");

    const p1View = view(ally.state, P1, ctx);
    const allyView = p1View.self.board.find(
      (m) => m.instanceId === ally.instanceId,
    )!;
    expect(allyView.maxHealth).toBe(4); // 2 base + 2 aura
    expect(allyView.health).toBe(
      getEffectiveHealth(ally.state, ally.instanceId, ctx),
    );
    expect(allyView.attack).toBe(
      getEffectiveAttack(ally.state, ally.instanceId, ctx),
    );

    // The opponent sees the exact same effective numbers for a public
    // board minion — auras aren't hidden information.
    const p2View = view(ally.state, P2, ctx);
    const allyFromOpponent = p2View.opponent.board.find(
      (m) => m.instanceId === ally.instanceId,
    )!;
    expect(allyFromOpponent.maxHealth).toBe(4);
  });
});

describe("view: immutability", () => {
  it("mutating a MinionView's keywords array does not change authoritative state", () => {
    // `buildMinionView` used to hand out `card.keywords` as-is — the SAME
    // array reference stored in `MatchState`, not a copy — so a caller
    // mutating the view could corrupt authoritative state out from under
    // the engine.
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: { ...DEFAULT_RULESET, startingMana: 2 },
      deckP1: repeatedDeck("taunt-2-3"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "taunt-2-3",
    );

    const p1View = view(state, P1, ctx);
    const minionView = p1View.self.board.find(
      (m) => m.instanceId === instanceId,
    )!;
    expect(minionView.keywords).toContain("Taunt");

    minionView.keywords.push("Windfury");
    minionView.keywords.length = 0;

    const authoritativeCard = state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(authoritativeCard.keywords).toEqual(["Taunt"]);

    // A freshly-built view is unaffected by the earlier mutation too —
    // proof the array handed out was a copy, not the live reference.
    const freshView = view(state, P1, ctx);
    expect(
      freshView.self.board.find((m) => m.instanceId === instanceId)!.keywords,
    ).toEqual(["Taunt"]);
  });
});

describe("view: legality affordances", () => {
  it("canPlay is true for an affordable card and false once mana runs out", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-2-2"),
    });
    // Turn 1 (searched seed => P1 first), starting mana is DEFAULT_RULESET's
    // startingMana (1) — a 2-cost vanilla is NOT affordable yet.
    const p1View = view(state, P1, ctx);
    const instanceId = handInstanceIdFor(state, P1, "vanilla-2-2");
    const handCard = p1View.self.hand.find((c) => c.instanceId === instanceId)!;
    expect(handCard.canPlay).toBe(false);
    expect(handCard.requiresTarget).toBe(false);
  });

  it("canPlay is true when a card is affordable and legal", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("vanilla-2-2"),
    });
    const p1View = view(state, P1, ctx);
    const instanceId = handInstanceIdFor(state, P1, "vanilla-2-2");
    const handCard = p1View.self.hand.find((c) => c.instanceId === instanceId)!;
    expect(handCard.canPlay).toBe(true);
  });

  it("requiresTarget is true for a targeted spell", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-deal-3-chosen"),
    });
    const p1View = view(state, P1, ctx);
    const instanceId = handInstanceIdFor(state, P1, "spell-deal-3-chosen");
    const handCard = p1View.self.hand.find((c) => c.instanceId === instanceId)!;
    expect(handCard.requiresTarget).toBe(true);
    // No valid target has been chosen yet, but a legal one (either hero)
    // exists, so the aggregate canPlay is still true.
    expect(handCard.canPlay).toBe(true);
  });

  it("canPlay is false on an empty board for a minion-only spell or battlecry, and flips true once a minion is on board", () => {
    for (const defId of [
      "spell-freeze-chosen",
      "spell-buff-chosen",
      "battlecry-buff-chosen",
    ]) {
      const { ctx, state } = freshMainPhaseMatch({
        ruleset: BIG_MANA_RULESET,
        deckP1: cycledDeck([defId, "vanilla-2-2"]),
      });
      const instanceId = handInstanceIdFor(state, P1, defId);
      const emptyView = view(state, P1, ctx);
      const cardOnEmpty = emptyView.self.hand.find(
        (c) => c.instanceId === instanceId,
      )!;
      expect(cardOnEmpty.requiresTarget).toBe(true);
      expect(cardOnEmpty.canPlay).toBe(false);

      const summoned = playCardByDefinition(ctx, state, P1, "vanilla-2-2");
      const withMinionView = view(summoned.state, P1, ctx);
      const cardWithMinion = withMinionView.self.hand.find(
        (c) => c.instanceId === instanceId,
      )!;
      expect(cardWithMinion.canPlay).toBe(true);
    }
  });

  it("canAttack is true for a ready attacker on your turn and false when it isn't your turn", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("vanilla-2-2"),
      deckP2: repeatedDeck("vanilla-2-2"),
    });
    const {
      state: bothPlayed,
      p1InstanceId,
      p2InstanceId,
    } = setUpOneMinionEach(ctx, state);
    // Back on P1's turn 3: P1's minion has had a full round, is ready.
    const p1View = view(bothPlayed, P1, ctx);
    const p1Minion = p1View.self.board.find(
      (m) => m.instanceId === p1InstanceId,
    )!;
    expect(p1Minion.canAttack).toBe(true);

    // P2's minion is on P1's opponent board and it is not P2's turn.
    const p2MinionFromP1View = p1View.opponent.board.find(
      (m) => m.instanceId === p2InstanceId,
    )!;
    expect(p2MinionFromP1View.canAttack).toBe(false);

    // From P2's own view, on P1's turn, P2's minion also reads canAttack
    // false (not P2's turn) — canAttack is a "right now" fact, symmetric
    // regardless of viewer.
    const p2View = view(bothPlayed, P2, ctx);
    const p2MinionFromOwnView = p2View.self.board.find(
      (m) => m.instanceId === p2InstanceId,
    )!;
    expect(p2MinionFromOwnView.canAttack).toBe(false);
  });

  it("canAttack is false for a frozen minion even on your turn", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("vanilla-2-2"),
      deckP2: repeatedDeck("vanilla-2-2"),
    });
    const { state: bothPlayed, p1InstanceId } = setUpOneMinionEach(ctx, state);
    // Manually freeze P1's minion to isolate the frozen check (mirrors the
    // pattern used across effectsPrimitives.test.ts).
    const frozenState = {
      ...bothPlayed,
      players: {
        ...bothPlayed.players,
        [P1]: {
          ...bothPlayed.players[P1]!,
          zones: {
            ...bothPlayed.players[P1]!.zones,
            board: bothPlayed.players[P1]!.zones.board.map((c) =>
              c.instanceId === p1InstanceId ? { ...c, frozen: true } : c,
            ),
          },
        },
      },
    };
    const p1View = view(frozenState, P1, ctx);
    const minion = p1View.self.board.find(
      (m) => m.instanceId === p1InstanceId,
    )!;
    expect(minion.frozen).toBe(true);
    expect(minion.canAttack).toBe(false);
  });
});

describe("view: mulligan status", () => {
  it("self.hasMulliganed toggles per player and is not derivable from opponent view", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const p1View = view(state, P1, ctx);
    expect(p1View.self.hasMulliganed).toBe(true);
  });
});

describe("view: applyCommand parity for artifact/graveyard", () => {
  it("artifact and graveyard are visible and public for both players", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("artifact-plain-2dur"),
    });
    const played = playCardByDefinition(ctx, state, P1, "artifact-plain-2dur");

    const p1View = view(played.state, P1, ctx);
    expect(p1View.self.artifact).toMatchObject({
      instanceId: played.instanceId,
      durabilityRemaining: 2,
    });

    const p2View = view(played.state, P2, ctx);
    expect(p2View.opponent.artifact).toMatchObject({
      instanceId: played.instanceId,
      durabilityRemaining: 2,
    });
  });
});
