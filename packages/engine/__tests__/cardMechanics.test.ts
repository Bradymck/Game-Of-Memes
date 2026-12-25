import { describe, it, expect } from "vitest";
import { applyCommand } from "../src/engine";
import { checkHeroDeaths } from "../src/rules/deaths";
import { getHealth } from "../src/rules/stats";
import { DEFAULT_RULESET } from "../src/constants";
import { repeatedDeck } from "./fixtures/content";
import {
  P1,
  P2,
  freshMainPhaseMatch,
  freshMatch,
  setUpOneMinionEach,
  makeContext,
} from "./fixtures/harness";

/**
 * Rewrite of the old `apps/web/lib/__tests__/cardMechanics.test.ts` (48
 * cases). That file imported only a type and re-implemented every formula
 * inline (`target.health - attacker.attack`, `field.length < 7`, etc.) — it
 * would pass unchanged even if the whole engine were deleted. Every test
 * below drives the real `createMatch`/`applyCommand` and reads the real
 * `CardInstance`/`MatchState` shape back out.
 *
 * Two assertions from the original suite are RESOLVED, not ported, because
 * they described the old buggy behavior, not a rule worth keeping:
 *   - "opponent starts with correct initial hand size (3 cards)" — the new
 *     Ruleset gives both players the same `startingHandSize` (4). There is
 *     no special-cased opponent hand size.
 *   - "opponent starts with 1 minion on board" — nothing pre-seeds either
 *     player's board. Both boards start empty; minions only appear via
 *     PlayCard.
 * See "Initial Game State" below for the corrected versions.
 */

function playFirstHandCard(
  state: Parameters<typeof applyCommand>[0],
  ctx: ReturnType<typeof makeContext>,
  playerId: string,
) {
  const instanceId = state.players[playerId]!.zones.hand[0]!.instanceId;
  const result = applyCommand(
    state,
    { type: "PlayCard", playerId, instanceId },
    ctx,
  );
  if (!result.ok)
    throw new Error(`setup: PlayCard failed: ${result.error.message}`);
  return { state: result.state, events: result.events, instanceId };
}

describe("Combat Math", () => {
  describe("Minion vs Minion", () => {
    it("applies mutual damage correctly", () => {
      const { ctx, state } = freshMainPhaseMatch({
        deckP1: repeatedDeck("m-a3-h5"),
        deckP2: repeatedDeck("m-a2-h4"),
      });
      const setup = setUpOneMinionEach(ctx, state);

      const result = applyCommand(
        setup.state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: setup.p1InstanceId,
          target: { kind: "minion", instanceId: setup.p2InstanceId },
        },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const attacker = result.state.players[P1]!.zones.board.find(
        (c) => c.instanceId === setup.p1InstanceId,
      )!;
      const target = result.state.players[P2]!.zones.board.find(
        (c) => c.instanceId === setup.p2InstanceId,
      )!;
      expect(getHealth(target)).toBe(1); // 4 - 3
      expect(getHealth(attacker)).toBe(3); // 5 - 2
    });

    it("attacker dies when its health is depleted", () => {
      const { ctx, state } = freshMainPhaseMatch({
        deckP1: repeatedDeck("m-a2-h3"),
        deckP2: repeatedDeck("m-a5-h10"),
      });
      const setup = setUpOneMinionEach(ctx, state);

      const result = applyCommand(
        setup.state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: setup.p1InstanceId,
          target: { kind: "minion", instanceId: setup.p2InstanceId },
        },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(
        result.state.players[P1]!.zones.board.find(
          (c) => c.instanceId === setup.p1InstanceId,
        ),
      ).toBeUndefined();
      expect(
        result.state.players[P1]!.zones.graveyard.some(
          (c) => c.instanceId === setup.p1InstanceId,
        ),
      ).toBe(true);
      const target = result.state.players[P2]!.zones.board.find(
        (c) => c.instanceId === setup.p2InstanceId,
      )!;
      expect(getHealth(target)).toBe(8); // 10 - 2, survives
    });

    it("target dies when its health is depleted", () => {
      const { ctx, state } = freshMainPhaseMatch({
        deckP1: repeatedDeck("m-a4-h5"),
        deckP2: repeatedDeck("m-a1-h3"),
      });
      const setup = setUpOneMinionEach(ctx, state);

      const result = applyCommand(
        setup.state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: setup.p1InstanceId,
          target: { kind: "minion", instanceId: setup.p2InstanceId },
        },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(
        result.state.players[P2]!.zones.graveyard.some(
          (c) => c.instanceId === setup.p2InstanceId,
        ),
      ).toBe(true);
      const attacker = result.state.players[P1]!.zones.board.find(
        (c) => c.instanceId === setup.p1InstanceId,
      )!;
      expect(getHealth(attacker)).toBe(4); // 5 - 1, survives
    });

    it("mutual kill sends both minions to their graveyards", () => {
      const { ctx, state } = freshMainPhaseMatch({
        deckP1: repeatedDeck("m-a3-h2"),
        deckP2: repeatedDeck("m-a5-h3"),
      });
      const setup = setUpOneMinionEach(ctx, state);

      const result = applyCommand(
        setup.state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: setup.p1InstanceId,
          target: { kind: "minion", instanceId: setup.p2InstanceId },
        },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.state.players[P1]!.zones.board).toHaveLength(0);
      expect(result.state.players[P2]!.zones.board).toHaveLength(0);
      expect(result.state.players[P1]!.zones.graveyard).toHaveLength(1);
      expect(result.state.players[P2]!.zones.graveyard).toHaveLength(1);
    });

    it("rejects an Attack from a 0-attack minion outright (a 0-attack minion can never legally attack)", () => {
      // Was: "0 attack deals no damage but still takes counter-damage" —
      // that premise no longer holds. `checkAttack`/`legalCommands` now
      // require `getEffectiveAttack(...) > 0` to even issue the command
      // (a real fixed finding: a 0-attack minion attacking was pure
      // downside for its own controller with zero upside, and was never
      // meant to be a legal action in the first place).
      const { ctx, state } = freshMainPhaseMatch({
        deckP1: repeatedDeck("m-a0-h5"),
        deckP2: repeatedDeck("m-a3-h5"),
      });
      const setup = setUpOneMinionEach(ctx, state);

      const result = applyCommand(
        setup.state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: setup.p1InstanceId,
          target: { kind: "minion", instanceId: setup.p2InstanceId },
        },
        ctx,
      );
      expect(result).toMatchObject({
        ok: false,
        error: { code: "ATTACKER_CANNOT_ACT" },
      });
    });

    it("calculates overkill correctly (health goes negative, minion still just dies once)", () => {
      const { ctx, state } = freshMainPhaseMatch({
        deckP1: repeatedDeck("m-a10-h5"),
        deckP2: repeatedDeck("m-a2-h3"),
      });
      const setup = setUpOneMinionEach(ctx, state);

      const result = applyCommand(
        setup.state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: setup.p1InstanceId,
          target: { kind: "minion", instanceId: setup.p2InstanceId },
        },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const deathEvents = result.events.filter((e) => e.type === "MinionDied");
      expect(deathEvents).toHaveLength(1);
      expect(deathEvents[0]).toMatchObject({ instanceId: setup.p2InstanceId });
    });
  });

  describe("Hero attacks", () => {
    it("applies damage to the opponent hero", () => {
      const { ctx, state } = freshMainPhaseMatch({
        deckP1: repeatedDeck("m-a5-h3-charge"),
      });
      const p1 = playFirstHandCard(state, ctx, P1);

      const result = applyCommand(
        p1.state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: p1.instanceId,
          target: { kind: "hero", playerId: P2 },
        },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.state.players[P2]!.heroHealth).toBe(25); // 30 - 5
    });

    it("does not deal counter-damage to the attacking minion", () => {
      const { ctx, state } = freshMainPhaseMatch({
        deckP1: repeatedDeck("m-a5-h3-charge"),
      });
      const p1 = playFirstHandCard(state, ctx, P1);
      const before = getHealth(
        p1.state.players[P1]!.zones.board.find(
          (c) => c.instanceId === p1.instanceId,
        )!,
      );

      const result = applyCommand(
        p1.state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: p1.instanceId,
          target: { kind: "hero", playerId: P2 },
        },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const after = getHealth(
        result.state.players[P1]!.zones.board.find(
          (c) => c.instanceId === p1.instanceId,
        )!,
      );
      expect(after).toBe(before);
    });

    it("can reduce hero health to exactly 0 and end the match", () => {
      const { ctx, state } = freshMainPhaseMatch({
        deckP1: repeatedDeck("m-a5-h3-charge"),
        ruleset: { ...DEFAULT_RULESET, startingHealth: 5 },
      });
      const p1 = playFirstHandCard(state, ctx, P1);

      const result = applyCommand(
        p1.state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: p1.instanceId,
          target: { kind: "hero", playerId: P2 },
        },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.state.players[P2]!.heroHealth).toBe(0);
      expect(result.state.phase).toBe("gameOver");
      expect(result.state.winnerId).toBe(P1);
      expect(result.events).toContainEqual({
        type: "MatchEnded",
        reason: "hero_death",
        winnerId: P1,
      });
    });

    it("can reduce hero health below 0 (overkill)", () => {
      const { ctx, state } = freshMainPhaseMatch({
        deckP1: repeatedDeck("m-a10-h5-charge"),
        ruleset: { ...DEFAULT_RULESET, startingHealth: 3 },
      });
      const p1 = playFirstHandCard(state, ctx, P1);

      const result = applyCommand(
        p1.state,
        {
          type: "Attack",
          playerId: P1,
          attackerInstanceId: p1.instanceId,
          target: { kind: "hero", playerId: P2 },
        },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.state.players[P2]!.heroHealth).toBe(-7); // 3 - 10
    });
  });
});

describe("Mana Validation", () => {
  it("allows playing a card when mana equals cost", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
    });
    expect(state.players[P1]!.mana).toBe(1);
    const result = playFirstHandCard(state, ctx, P1);
    expect(result.state.players[P1]!.mana).toBe(0);
  });

  it("prevents playing a card when mana is insufficient", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-2-2"),
    });
    expect(state.players[P1]!.mana).toBe(1); // costs 2, has 1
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

  it("deducts the exact mana cost after playing a card", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
      ruleset: { ...DEFAULT_RULESET, startingMana: 7 },
    });
    const result = playFirstHandCard(state, ctx, P1);
    expect(result.state.players[P1]!.mana).toBe(6); // 7 - 1
  });

  it("handles 0-cost cards", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("zero-cost-1-1"),
      ruleset: { ...DEFAULT_RULESET, startingMana: 0 },
    });
    expect(state.players[P1]!.mana).toBe(0);
    const result = playFirstHandCard(state, ctx, P1);
    expect(result.state.players[P1]!.mana).toBe(0);
    expect(result.state.players[P1]!.zones.board).toHaveLength(1);
  });
});

describe("Board Limits", () => {
  it("allows placing a minion when the board has space, and fills to exactly the cap", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
      ruleset: {
        ...DEFAULT_RULESET,
        boardCap: 2,
        startingMana: 5,
        startingHandSize: 5,
      },
    });
    const p1 = playFirstHandCard(state, ctx, P1);
    expect(p1.state.players[P1]!.zones.board).toHaveLength(1);

    const p2 = playFirstHandCard(p1.state, ctx, P1);
    expect(p2.state.players[P1]!.zones.board).toHaveLength(2); // at cap
  });

  it("prevents placing a minion when the board is full", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
      ruleset: {
        ...DEFAULT_RULESET,
        boardCap: 2,
        startingMana: 5,
        startingHandSize: 5,
      },
    });
    const p1 = playFirstHandCard(state, ctx, P1);
    const p2 = playFirstHandCard(p1.state, ctx, P1);
    expect(p2.state.players[P1]!.zones.board).toHaveLength(2);

    const instanceId = p2.state.players[P1]!.zones.hand[0]!.instanceId;
    const result = applyCommand(
      p2.state,
      { type: "PlayCard", playerId: P1, instanceId },
      ctx,
    );
    expect(result).toMatchObject({ ok: false, error: { code: "BOARD_FULL" } });
  });
});

describe("Deck Operations", () => {
  it("draws the top card of the deck into hand on the new active player's turn", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const topOfP2Deck = state.players[P2]!.zones.deck[0]!;

    const result = applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(
      result.state.players[P2]!.zones.hand.some(
        (c) => c.instanceId === topOfP2Deck.instanceId,
      ),
    ).toBe(true);
    expect(
      result.state.players[P2]!.zones.deck.some(
        (c) => c.instanceId === topOfP2Deck.instanceId,
      ),
    ).toBe(false);
    expect(result.events).toContainEqual({
      type: "CardDrawn",
      playerId: P2,
      instanceId: topOfP2Deck.instanceId,
      definitionId: topOfP2Deck.definitionId,
    });
  });

  /**
   * REPLACES the old "shuffles graveyard into deck when deck is empty" /
   * "handles empty deck and empty graveyard" tests. The new Ruleset makes
   * fatigue explicit (see turnsAndFatigue.test.ts) — there is no graveyard
   * reshuffle. With fatigue OFF, drawing from an empty deck is simply a
   * no-op: no card, no damage, no event.
   */
  it("drawing from an empty deck with fatigue disabled is a no-op", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: {
        ...DEFAULT_RULESET,
        deckSize: 4,
        startingHandSize: 4,
        fatigueEnabled: false,
      },
    });
    expect(state.players[P2]!.zones.deck).toHaveLength(0);
    const handBefore = state.players[P2]!.zones.hand.length;
    const healthBefore = state.players[P2]!.heroHealth;

    const result = applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.state.players[P2]!.zones.hand).toHaveLength(handBefore);
    expect(result.state.players[P2]!.heroHealth).toBe(healthBefore);
    expect(result.events.some((e) => e.type === "CardDrawn")).toBe(false);
    expect(result.events.some((e) => e.type === "FatigueDamage")).toBe(false);
  });
});

describe("Game Over Conditions", () => {
  it("match ends with hero_death when a hero drops to lethal", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a5-h3-charge"),
      ruleset: { ...DEFAULT_RULESET, startingHealth: 5 },
    });
    const p1 = playFirstHandCard(state, ctx, P1);
    const result = applyCommand(
      p1.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: p1.instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.phase).toBe("gameOver");
    expect(result.state.winnerId).toBe(P1);
  });

  it("match continues when both heroes still have health", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a2-h3-charge"),
    });
    const p1 = playFirstHandCard(state, ctx, P1);
    const result = applyCommand(
      p1.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: p1.instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.phase).toBe("main");
    expect(result.state.winnerId).toBeNull();
  });

  it("if both heroes are already at lethal in the same resolution, the active player loses", () => {
    // Not reachable via legal play in stage 1 (nothing damages both heroes
    // in one resolution) — this exercises the documented tie-break rule
    // directly against the real function that implements it.
    const { state } = freshMatch();
    const bothDead = {
      ...state,
      players: {
        ...state.players,
        [P1]: { ...state.players[P1]!, heroHealth: 0 },
        [P2]: { ...state.players[P2]!, heroHealth: 0 },
      },
      activePlayerId: P1,
    };
    const result = checkHeroDeaths(bothDead);
    expect(result.state.phase).toBe("gameOver");
    expect(result.state.winnerId).toBe(P2); // the non-active player wins
    expect(result.events).toContainEqual({
      type: "MatchEnded",
      reason: "hero_death",
      winnerId: P2,
    });
  });
});

describe("Summoning Sickness", () => {
  it("a newly played creature cannot attack this turn", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
    });
    const p1 = playFirstHandCard(state, ctx, P1);
    const card = p1.state.players[P1]!.zones.board[0]!;
    expect(card.canAttack).toBe(false);
    expect(card.attacksRemaining).toBe(0);
  });

  it("rejects an Attack command from a summoning-sick creature", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
    });
    const p1 = playFirstHandCard(state, ctx, P1);
    const result = applyCommand(
      p1.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: p1.instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "ATTACKER_CANNOT_ACT" },
    });
  });

  it("can attack after a full round passes back to its controller", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
    });
    const p1 = playFirstHandCard(state, ctx, P1);

    const afterP1End = applyCommand(
      p1.state,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    expect(afterP1End.ok).toBe(true);
    if (!afterP1End.ok) return;
    const afterP2End = applyCommand(
      afterP1End.state,
      { type: "EndTurn", playerId: P2 },
      ctx,
    );
    expect(afterP2End.ok).toBe(true);
    if (!afterP2End.ok) return;

    const card = afterP2End.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === p1.instanceId,
    )!;
    expect(card.canAttack).toBe(true);
    expect(card.attacksRemaining).toBe(1);
  });
});

describe("Mana Progression", () => {
  it("grows each player's own maxMana turn over turn, capped at ruleset.maxMana", () => {
    const { ctx, state } = freshMainPhaseMatch();
    let s = state;
    let activePlayer = P1;
    const maxManaHistory: number[] = [s.players[P1]!.maxMana];

    for (let i = 0; i < 20; i++) {
      const result = applyCommand(
        s,
        { type: "EndTurn", playerId: activePlayer },
        ctx,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      s = result.state;
      activePlayer = s.activePlayerId;
      maxManaHistory.push(s.players[activePlayer]!.maxMana);
    }

    // Never exceeds the cap.
    expect(Math.max(...maxManaHistory)).toBeLessThanOrEqual(
      DEFAULT_RULESET.maxMana,
    );
    // Reaches the cap eventually.
    expect(maxManaHistory[maxManaHistory.length - 1]).toBe(
      DEFAULT_RULESET.maxMana,
    );
    // Monotonically non-decreasing per player turn.
    for (let i = 1; i < maxManaHistory.length; i++) {
      expect(maxManaHistory[i]).toBeGreaterThanOrEqual(maxManaHistory[i - 1]!);
    }
  });

  it("refills mana to max at the start of a turn, even after spending it all", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
    });
    const p1 = playFirstHandCard(state, ctx, P1); // spends the only mana point
    expect(p1.state.players[P1]!.mana).toBe(0);

    const afterP1 = applyCommand(
      p1.state,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    expect(afterP1.ok).toBe(true);
    if (!afterP1.ok) return;
    const afterP2 = applyCommand(
      afterP1.state,
      { type: "EndTurn", playerId: P2 },
      ctx,
    );
    expect(afterP2.ok).toBe(true);
    if (!afterP2.ok) return;

    expect(afterP2.state.players[P1]!.mana).toBe(
      afterP2.state.players[P1]!.maxMana,
    );
  });
});

describe("Initial Game State", () => {
  it("both players start with the ruleset's starting hand size (resolves the old 4-vs-3 asymmetry)", () => {
    const { state } = freshMainPhaseMatch();
    expect(state.players[P1]!.zones.hand).toHaveLength(
      DEFAULT_RULESET.startingHandSize,
    );
    expect(state.players[P2]!.zones.hand).toHaveLength(
      DEFAULT_RULESET.startingHandSize,
    );
  });

  it("both boards start empty (resolves the old 'opponent starts with 1 minion' assertion)", () => {
    const { state } = freshMatch();
    expect(state.players[P1]!.zones.board).toHaveLength(0);
    expect(state.players[P2]!.zones.board).toHaveLength(0);
  });

  it("both players start with the ruleset's starting mana", () => {
    const { state } = freshMatch();
    expect(state.players[P1]!.mana).toBe(DEFAULT_RULESET.startingMana);
    expect(state.players[P2]!.mana).toBe(DEFAULT_RULESET.startingMana);
  });

  it("both players start with the ruleset's starting health", () => {
    const { state } = freshMatch();
    expect(state.players[P1]!.heroHealth).toBe(DEFAULT_RULESET.startingHealth);
    expect(state.players[P2]!.heroHealth).toBe(DEFAULT_RULESET.startingHealth);
  });

  it("match starts at turn 1", () => {
    const { state } = freshMatch();
    expect(state.turnNumber).toBe(1);
  });

  it("match is not over at start", () => {
    const { state } = freshMatch();
    expect(state.phase).not.toBe("gameOver");
    expect(state.winnerId).toBeNull();
  });
});

describe("Graveyard Mechanics", () => {
  it("a dead minion moves to its owner's graveyard", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a4-h5"),
      deckP2: repeatedDeck("m-a1-h3"),
    });
    const setup = setUpOneMinionEach(ctx, state);
    const result = applyCommand(
      setup.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: setup.p1InstanceId,
        target: { kind: "minion", instanceId: setup.p2InstanceId },
      },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.state.players[P2]!.zones.graveyard.map((c) => c.instanceId),
    ).toEqual([setup.p2InstanceId]);
  });

  it("multiple minions dying in one resolution all move to the graveyard", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-1-1"),
      deckP2: repeatedDeck("vanilla-1-1"),
    });
    const setup = setUpOneMinionEach(ctx, state);
    const result = applyCommand(
      setup.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: setup.p1InstanceId,
        target: { kind: "minion", instanceId: setup.p2InstanceId },
      },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.players[P1]!.zones.graveyard).toHaveLength(1);
    expect(result.state.players[P2]!.zones.graveyard).toHaveLength(1);
  });

  it("living minions do not move to the graveyard", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a1-h3"),
      deckP2: repeatedDeck("m-a1-h3"),
    });
    const setup = setUpOneMinionEach(ctx, state);
    const result = applyCommand(
      setup.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: setup.p1InstanceId,
        target: { kind: "minion", instanceId: setup.p2InstanceId },
      },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.players[P1]!.zones.graveyard).toHaveLength(0);
    expect(result.state.players[P2]!.zones.graveyard).toHaveLength(0);
  });
});

describe("Attack Rules", () => {
  it("cannot attack the hero while the opponent has a Taunt minion", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a2-h3"),
      deckP2: repeatedDeck("taunt-2-3"),
      ruleset: { ...DEFAULT_RULESET, startingMana: 2 },
    });
    const setup = setUpOneMinionEach(ctx, state);
    const result = applyCommand(
      setup.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: setup.p1InstanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "TAUNT_ACTIVE" },
    });
  });

  /**
   * The old engine blanket-blocked hero attacks whenever the opponent had
   * ANY minion at all. The new engine's Ruleset makes Taunt an explicit
   * per-minion keyword — a non-Taunt minion no longer blocks face damage.
   */
  it("CAN attack the hero when the opponent has minions but none have Taunt", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a2-h3"),
      deckP2: repeatedDeck("vanilla-2-2"),
      ruleset: { ...DEFAULT_RULESET, startingMana: 2 },
    });
    const setup = setUpOneMinionEach(ctx, state);
    const result = applyCommand(
      setup.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: setup.p1InstanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(result.ok).toBe(true);
  });

  it("an attacker's attacksRemaining hits 0 and canAttack flips false after attacking", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a2-h3"),
    });
    const p1 = playFirstHandCard(state, ctx, P1);
    const afterRound = applyCommand(
      p1.state,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    expect(afterRound.ok).toBe(true);
    if (!afterRound.ok) return;
    const afterRound2 = applyCommand(
      afterRound.state,
      { type: "EndTurn", playerId: P2 },
      ctx,
    );
    expect(afterRound2.ok).toBe(true);
    if (!afterRound2.ok) return;

    const result = applyCommand(
      afterRound2.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: p1.instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const attacker = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === p1.instanceId,
    )!;
    expect(attacker.attacksRemaining).toBe(0);
    expect(attacker.canAttack).toBe(false);
  });
});
