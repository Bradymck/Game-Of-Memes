import { describe, it, expect } from "vitest";
import { applyCommand } from "../src/engine";
import { resolveEffects } from "../src/effects/resolveQueue";
import { DEFAULT_RULESET } from "../src/constants";
import { repeatedDeck } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  playCardByDefinition,
  setUpOneMinionEach,
} from "./fixtures/harness";

describe("battlecry", () => {
  it("a Creature's battlecry resolves against the command's chosen target", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("battlecry-deal-2-chosen"),
    });
    const { state } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "battlecry-deal-2-chosen",
      {
        target: { kind: "hero", playerId: P2 },
      },
    );
    expect(state.players[P2]!.heroHealth).toBe(28);
  });

  it("a battlecry can summon an additional minion", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("battlecry-summon-token"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "battlecry-summon-token",
    );
    const board = state.players[P1]!.zones.board;
    expect(board).toHaveLength(2);
    expect(
      board.some(
        (c) =>
          c.instanceId === instanceId &&
          c.definitionId === "battlecry-summon-token",
      ),
    ).toBe(true);
    expect(board.some((c) => c.definitionId === "token-1-1")).toBe(true);
  });

  it("a battlecry can affect its own just-summoned instance via 'self'", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("battlecry-grant-taunt-self"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "battlecry-grant-taunt-self",
    );
    const card = state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(card.keywords).toContain("Taunt");
  });

  it("a Spell's on-play effect is also modeled as its battlecry trigger", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-draw-2-self"),
    });
    const before = mainState.players[P1]!.zones.hand.length;
    const { state } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "spell-draw-2-self",
    );
    // -1 for the spell itself leaving hand, +2 drawn.
    expect(state.players[P1]!.zones.hand.length).toBe(before - 1 + 2);
  });
});

describe("deathrattle ordering", () => {
  it("a deathrattle that kills another minion whose deathrattle then fires resolves depth-first, in order, before the rest of the queue", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("deathrattle-3-random-enemy"),
      deckP2: repeatedDeck("deathrattle-2-opponent-hero"),
    });
    const a = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "deathrattle-3-random-enemy",
    );

    const endTurn1 = applyCommand(
      a.state,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    if (!endTurn1.ok) throw new Error(endTurn1.error.message);
    const b = playCardByDefinition(
      ctx,
      endTurn1.state,
      P2,
      "deathrattle-2-opponent-hero",
    );

    // Kill A (2/2) directly with a 3-damage chosen effect, exactly what a
    // targeted spell's battlecry would enqueue. A's deathrattle deals 3 to
    // the sole enemy minion (deterministically B — the only candidate for
    // `randomEnemyMinion`), killing it, which in turn fires B's deathrattle
    // (2 damage to B's controller's opponent, i.e. P1's hero).
    const result = resolveEffects(
      b.state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 3,
          },
          sourceInstanceId: "n/a",
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId: a.instanceId },
        },
      ],
      ctx,
    );

    const eventTypes = result.events.map((e) => e.type);
    expect(eventTypes.filter((t) => t === "MinionDied")).toHaveLength(2);
    expect(eventTypes.filter((t) => t === "DeathrattleTriggered")).toHaveLength(
      2,
    );

    const firstDied = eventTypes.indexOf("MinionDied");
    const firstRattle = eventTypes.indexOf("DeathrattleTriggered");
    const secondDied = eventTypes.indexOf("MinionDied", firstDied + 1);
    const secondRattle = eventTypes.indexOf(
      "DeathrattleTriggered",
      firstRattle + 1,
    );
    expect(firstDied).toBeLessThan(firstRattle);
    expect(firstRattle).toBeLessThan(secondDied);
    expect(secondDied).toBeLessThan(secondRattle);

    expect(result.state.players[P1]!.zones.board).toHaveLength(0);
    expect(result.state.players[P2]!.zones.board).toHaveLength(0);
    expect(
      result.state.players[P1]!.zones.graveyard.some(
        (c) => c.instanceId === a.instanceId,
      ),
    ).toBe(true);
    expect(
      result.state.players[P2]!.zones.graveyard.some(
        (c) => c.instanceId === b.instanceId,
      ),
    ).toBe(true);
    expect(result.state.players[P1]!.heroHealth).toBe(28); // B's deathrattle hit P1's hero for 2
  });

  it("Attack still resolves a killed minion's deathrattle even when the attacking player's hero is already lethal", () => {
    // Reviewer's repro for the ordering bug: `engine.ts`'s "Attack" case
    // used to run `checkHeroDeaths` on the raw post-combat state BEFORE
    // resolving `combat.triggered` — so once a hero reads as already dead
    // going into that check, the match is marked over and any deathrattle
    // from a minion this SAME attack just killed is silently dropped,
    // never even emitting `DeathrattleTriggered`.
    //
    // A hero can never actually reach lethal health without every other
    // code path (`resolveEffects`, `endTurn`'s draws, etc.) immediately
    // catching it via its own `checkHeroDeaths` call — so the only way to
    // exercise this exact ordering is to construct the otherwise-
    // unreachable precondition directly (same direct-state-manipulation
    // style `__tests__/turnsAndFatigue.test.ts`'s "Frozen" test already
    // uses): a player whose hero is already at lethal health while
    // `phase` is still `"main"`.
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: { ...DEFAULT_RULESET, startingMana: 2 },
      deckP1: repeatedDeck("m-a5-h10"),
      deckP2: repeatedDeck("deathrattle-2-opponent-hero"),
    });
    const { state, p1InstanceId, p2InstanceId } = setUpOneMinionEach(
      ctx,
      mainState,
    );

    const riggedState = {
      ...state,
      players: {
        ...state.players,
        [P1]: { ...state.players[P1]!, heroHealth: 0 },
      },
    };

    const result = applyCommand(
      riggedState,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: p1InstanceId,
        target: { kind: "minion", instanceId: p2InstanceId },
      },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // The killed defender's deathrattle (2 damage to P1's hero) must still
    // fire and be reported, not get silently dropped.
    expect(
      result.events.some(
        (e) =>
          e.type === "DeathrattleTriggered" && e.instanceId === p2InstanceId,
      ),
    ).toBe(true);
    expect(
      result.events.some(
        (e) =>
          e.type === "DamageDealt" && e.targetPlayerId === P1 && e.amount === 2,
      ),
    ).toBe(true);
    expect(result.state.players[P1]!.heroHealth).toBe(-2);
    expect(result.state.phase).toBe("gameOver");
    expect(result.state.winnerId).toBe(P2);
  });
});

describe("turnStart/turnEnd wiring", () => {
  it("fires end-of-turn effects, then passes the turn, then start-of-turn effects, then the draw — in that order", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("turnend-deal-1-opponent-hero"),
      deckP2: repeatedDeck("turnstart-heal-1-self-hero"),
    });

    // Turn 1 (P1): play P1's turnEnd(self) card, then end turn.
    const p1Board = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "turnend-deal-1-opponent-hero",
    );
    const endTurn1 = applyCommand(
      p1Board.state,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    if (!endTurn1.ok) throw new Error(endTurn1.error.message);

    // Turn 2 (P2): play P2's turnStart(self) card, pre-damage P2's own hero
    // so the upcoming heal is observable, then end turn.
    const p2Board = playCardByDefinition(
      ctx,
      endTurn1.state,
      P2,
      "turnstart-heal-1-self-hero",
    );
    const damaged = resolveEffects(
      p2Board.state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "heroSelf" },
            amount: 5,
          },
          sourceInstanceId: "n/a",
          controllerId: P2,
        },
      ],
      ctx,
    ).state;
    const endTurn2 = applyCommand(
      damaged,
      { type: "EndTurn", playerId: P2 },
      ctx,
    );
    if (!endTurn2.ok) throw new Error(endTurn2.error.message);

    // Turn 3 (P1): both cards are now on board. Ending P1's turn exercises
    // exactly: turnEnd(P1, self) [damages P2's hero] -> turn passes
    // (TurnStarted P2) -> turnStart(P2, self) [heals P2's hero] -> draw(P2).
    const beforeP2Health = endTurn2.state.players[P2]!.heroHealth;
    const endTurn3 = applyCommand(
      endTurn2.state,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    if (!endTurn3.ok) throw new Error(endTurn3.error.message);

    const eventTypes = endTurn3.events.map((e) => e.type);
    const damageIndex = endTurn3.events.findIndex(
      (e) => e.type === "DamageDealt" && e.targetPlayerId === P2,
    );
    const turnStartedIndex = eventTypes.indexOf("TurnStarted");
    const healIndex = endTurn3.events.findIndex(
      (e) => e.type === "HealApplied" && e.targetPlayerId === P2,
    );
    const drawIndex = eventTypes.indexOf("CardDrawn");

    expect(damageIndex).toBeGreaterThanOrEqual(0);
    expect(healIndex).toBeGreaterThanOrEqual(0);
    expect(damageIndex).toBeLessThan(turnStartedIndex);
    expect(turnStartedIndex).toBeLessThan(healIndex);
    expect(healIndex).toBeLessThan(drawIndex);

    // -1 (turnEnd damage) then +1 (turnStart heal) nets to unchanged.
    expect(endTurn3.state.players[P2]!.heroHealth).toBe(beforeP2Health);
  });
});
