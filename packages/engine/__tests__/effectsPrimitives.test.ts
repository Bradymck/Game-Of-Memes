import { describe, it, expect } from "vitest";
import { applyCommand } from "../src/engine";
import { resolveEffects } from "../src/effects/resolveQueue";
import type { QueuedEffect } from "../src/types/effects";
import { getAttack, getHealth } from "../src/rules/stats";
import { DEFAULT_RULESET } from "../src/constants";
import { repeatedDeck } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  playCardByDefinition,
} from "./fixtures/harness";

/** Every effect primitive, exercised directly through `resolveEffects` on a
 * hand-built board so each test can assert exact before/after stats without
 * a full command round-trip. */

describe("effect primitives", () => {
  it("dealDamage: chosen minion takes damage", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("m-a1-h3"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "m-a1-h3",
    );

    const queue: QueuedEffect[] = [
      {
        effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 2 },
        sourceInstanceId: instanceId,
        controllerId: P2,
        chosenTarget: { kind: "minion", instanceId },
      },
    ];
    const result = resolveEffects(state, queue, ctx);
    const card = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(getHealth(card)).toBe(1);
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "DamageDealt",
        targetInstanceId: instanceId,
        amount: 2,
      }),
    );
  });

  it("dealDamage: chosen hero takes damage", () => {
    const { ctx, state } = freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET });
    const queue: QueuedEffect[] = [
      {
        effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 5 },
        sourceInstanceId: "n/a",
        controllerId: P1,
        chosenTarget: { kind: "hero", playerId: P2 },
      },
    ];
    const result = resolveEffects(state, queue, ctx);
    expect(result.state.players[P2]!.heroHealth).toBe(25);
  });

  it("dealDamage: Divine Shield absorbs one hit, then damage applies normally", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("divine-shield-2-5"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "divine-shield-2-5",
    );

    const dealOnce = (s: typeof state) =>
      resolveEffects(
        s,
        [
          {
            effect: {
              kind: "dealDamage",
              selector: { kind: "chosen" },
              amount: 3,
            },
            sourceInstanceId: instanceId,
            controllerId: P2,
            chosenTarget: { kind: "minion", instanceId },
          },
        ],
        ctx,
      );

    const first = dealOnce(state);
    const cardAfterFirst = first.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(cardAfterFirst.divineShieldActive).toBe(false);
    expect(getHealth(cardAfterFirst)).toBe(5); // shield absorbed entirely

    const second = dealOnce(first.state);
    const cardAfterSecond = second.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(getHealth(cardAfterSecond)).toBe(2);
  });

  it("dealDamage: zero damage does not consume Divine Shield", () => {
    // `rules/combat.ts::applyDamageToMinion` used to test
    // `divineShieldActive` before checking `amount` — a 0-damage hit
    // (e.g. a 0-attack minion's counter-hit, or any effect resolving to
    // 0 after modifiers) would still burn the shield off for nothing. A
    // real 0-attack minion can no longer even issue an Attack command at
    // all (a separate fix — `getEffectiveAttack(...) > 0` is now part of
    // `checkAttack`'s legality gate), so this exercises the primitive
    // directly rather than through a full Attack command.
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("divine-shield-2-5"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "divine-shield-2-5",
    );

    const result = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 0,
          },
          sourceInstanceId: instanceId,
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    );

    const card = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(card.divineShieldActive).toBe(true); // still armed
    expect(getHealth(card)).toBe(5); // untouched
    expect(
      result.events.some(
        (e) => e.type === "DamageDealt" && e.absorbedByDivineShield,
      ),
    ).toBe(false); // no absorption event either — the hit never happened
  });

  it("heal: never above max health, on a minion", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("m-a1-h3"),
    });
    const { state: dmgState, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "m-a1-h3",
    );
    const damaged = resolveEffects(
      dmgState,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 2,
          },
          sourceInstanceId: instanceId,
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    ).state;

    const healed = resolveEffects(
      damaged,
      [
        {
          effect: { kind: "heal", selector: { kind: "chosen" }, amount: 10 },
          sourceInstanceId: instanceId,
          controllerId: P1,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    );
    const card = healed.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(getHealth(card)).toBe(3); // capped at base max health, not 3 + 10 - 2
    expect(healed.events).toContainEqual(
      expect.objectContaining({
        type: "HealApplied",
        targetInstanceId: instanceId,
        amount: 2,
      }),
    );
  });

  it("heal: never above ruleset.startingHealth, on a hero", () => {
    const { ctx, state } = freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET });
    const damaged = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 5,
          },
          sourceInstanceId: "n/a",
          controllerId: P1,
          chosenTarget: { kind: "hero", playerId: P1 },
        },
      ],
      ctx,
    ).state;

    const healed = resolveEffects(
      damaged,
      [
        {
          effect: { kind: "heal", selector: { kind: "heroSelf" }, amount: 100 },
          sourceInstanceId: "n/a",
          controllerId: P1,
        },
      ],
      ctx,
    );
    expect(healed.state.players[P1]!.heroHealth).toBe(30);
  });

  it("buff: permanently increases attack and health", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "vanilla-2-2",
    );

    const result = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "buff",
            selector: { kind: "chosen" },
            attack: 3,
            health: 2,
          },
          sourceInstanceId: instanceId,
          controllerId: P1,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    );
    const card = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(getAttack(card)).toBe(5);
    expect(getHealth(card)).toBe(4);
    expect(result.events).toContainEqual({
      type: "BuffApplied",
      instanceId,
      attackDelta: 3,
      healthDelta: 2,
    });
  });

  it("draw: draws the requested number of cards for the given side", () => {
    const { ctx, state } = freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET });
    const before = state.players[P1]!.zones.hand.length;
    const result = resolveEffects(
      state,
      [
        {
          effect: { kind: "draw", side: "self", amount: 2 },
          sourceInstanceId: "n/a",
          controllerId: P1,
        },
      ],
      ctx,
    );
    expect(result.state.players[P1]!.zones.hand.length).toBe(before + 2);
    expect(result.events.filter((e) => e.type === "CardDrawn")).toHaveLength(2);
  });

  it("draw: side 'opponent' draws for the effect's controller's opponent", () => {
    const { ctx, state } = freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET });
    const before = state.players[P2]!.zones.hand.length;
    const result = resolveEffects(
      state,
      [
        {
          effect: { kind: "draw", side: "opponent", amount: 1 },
          sourceInstanceId: "n/a",
          controllerId: P1,
        },
      ],
      ctx,
    );
    expect(result.state.players[P2]!.zones.hand.length).toBe(before + 1);
  });

  it("summon: creates new board instances with fresh unique ids, respects board cap", () => {
    const { ctx, state } = freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET });
    const result = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "summon",
            side: "self",
            definitionId: "token-1-1",
            count: 2,
          },
          sourceInstanceId: "n/a",
          controllerId: P1,
        },
      ],
      ctx,
    );
    const board = result.state.players[P1]!.zones.board;
    expect(board).toHaveLength(2);
    expect(board[0]!.definitionId).toBe("token-1-1");
    expect(board[0]!.instanceId).not.toBe(board[1]!.instanceId);
    expect(getAttack(board[0]!)).toBe(1);
    expect(getHealth(board[0]!)).toBe(1);
    expect(
      result.events.filter((e) => e.type === "MinionSummoned"),
    ).toHaveLength(2);
  });

  it("summon: silently drops summons once the board is full", () => {
    const { ctx, state } = freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET });
    const full = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "summon",
            side: "self",
            definitionId: "token-1-1",
            count: state.ruleset.boardCap,
          },
          sourceInstanceId: "n/a",
          controllerId: P1,
        },
      ],
      ctx,
    ).state;
    expect(full.players[P1]!.zones.board).toHaveLength(state.ruleset.boardCap);

    const overflow = resolveEffects(
      full,
      [
        {
          effect: {
            kind: "summon",
            side: "self",
            definitionId: "token-1-1",
            count: 3,
          },
          sourceInstanceId: "n/a",
          controllerId: P1,
        },
      ],
      ctx,
    );
    expect(overflow.state.players[P1]!.zones.board).toHaveLength(
      state.ruleset.boardCap,
    );
    expect(
      overflow.events.filter((e) => e.type === "MinionSummoned"),
    ).toHaveLength(0);
  });

  it("destroy: bypasses Divine Shield outright (unlike dealDamage)", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("divine-shield-2-5"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "divine-shield-2-5",
    );

    const result = resolveEffects(
      state,
      [
        {
          effect: { kind: "destroy", selector: { kind: "chosen" } },
          sourceInstanceId: instanceId,
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    );
    expect(result.state.players[P1]!.zones.board).toHaveLength(0);
    expect(
      result.state.players[P1]!.zones.graveyard.some(
        (c) => c.instanceId === instanceId,
      ),
    ).toBe(true);
    expect(result.events).toContainEqual(
      expect.objectContaining({ type: "MinionDied", instanceId }),
    );
  });

  it("silence: strips keywords/buffs/Divine Shield and future bindings, keeps base stats and damage", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("divine-shield-2-5"),
    });
    const { state: played, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "divine-shield-2-5",
    );
    const buffed = resolveEffects(
      played,
      [
        {
          effect: {
            kind: "buff",
            selector: { kind: "chosen" },
            attack: 2,
            health: 2,
          },
          sourceInstanceId: instanceId,
          controllerId: P1,
          chosenTarget: { kind: "minion", instanceId },
        },
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 1,
          },
          sourceInstanceId: instanceId,
          controllerId: P1,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    ).state;
    // Shield absorbed the dealDamage entirely, but let's actually damage it
    // for real by hitting it twice (first consumes the shield).
    const damagedTwice = resolveEffects(
      buffed,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 3,
          },
          sourceInstanceId: instanceId,
          controllerId: P1,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    ).state;

    const silenced = resolveEffects(
      damagedTwice,
      [
        {
          effect: { kind: "silence", selector: { kind: "chosen" } },
          sourceInstanceId: instanceId,
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    );
    const card = silenced.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(card.keywords).toEqual([]);
    expect(card.divineShieldActive).toBe(false);
    expect(card.permanentAttackBuff).toBe(0);
    expect(card.permanentHealthBuff).toBe(0);
    expect(card.silenced).toBe(true);
    expect(card.baseAttack).toBe(2);
    expect(card.baseHealth).toBe(5);
    expect(card.damageTaken).toBe(3); // damage stays
    expect(silenced.events).toContainEqual({ type: "Silenced", instanceId });
  });

  it("silence: also clears frozen and clamps attacksRemaining to at most 1 (stripping Windfury shouldn't leave a banked second attack)", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("windfury-3-3"),
    });
    const { state: played, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "windfury-3-3",
    );
    const afterP1End = applyCommand(
      played,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    if (!afterP1End.ok) throw new Error(afterP1End.error.message);
    const afterP2End = applyCommand(
      afterP1End.state,
      { type: "EndTurn", playerId: P2 },
      ctx,
    );
    if (!afterP2End.ok) throw new Error(afterP2End.error.message);

    const readyCard = afterP2End.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(readyCard.attacksRemaining).toBe(2); // Windfury, fresh turn start

    const frozen = resolveEffects(
      afterP2End.state,
      [
        {
          effect: { kind: "freeze", selector: { kind: "chosen" } },
          sourceInstanceId: instanceId,
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    ).state;
    expect(
      frozen.players[P1]!.zones.board.find((c) => c.instanceId === instanceId)!
        .frozen,
    ).toBe(true);

    const silenced = resolveEffects(
      frozen,
      [
        {
          effect: { kind: "silence", selector: { kind: "chosen" } },
          sourceInstanceId: instanceId,
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    ).state;
    const card = silenced.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(card.frozen).toBe(false);
    expect(card.attacksRemaining).toBeLessThanOrEqual(1);
  });

  it("silence: a silenced minion's deathrattle no longer fires", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("deathrattle-2-opponent-hero"),
    });
    const { state: played, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "deathrattle-2-opponent-hero",
    );
    const silenced = resolveEffects(
      played,
      [
        {
          effect: { kind: "silence", selector: { kind: "chosen" } },
          sourceInstanceId: instanceId,
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    ).state;

    const killed = resolveEffects(
      silenced,
      [
        {
          effect: { kind: "destroy", selector: { kind: "chosen" } },
          sourceInstanceId: instanceId,
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    );
    expect(killed.events.some((e) => e.type === "DeathrattleTriggered")).toBe(
      false,
    );
    expect(killed.state.players[P2]!.heroHealth).toBe(30); // no damage from the (suppressed) deathrattle
  });

  it("freeze: sets frozen, blocking further attacks", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("m-a5-h3-charge"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "m-a5-h3-charge",
    );

    const result = resolveEffects(
      state,
      [
        {
          effect: { kind: "freeze", selector: { kind: "chosen" } },
          sourceInstanceId: instanceId,
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    );
    const card = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(card.frozen).toBe(true);
    expect(result.events).toContainEqual({ type: "Frozen", instanceId });
  });

  it("grantKeyword: adds a keyword and fires the keyword's immediate side effects", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "vanilla-2-2",
    );
    expect(state.players[P1]!.zones.board[0]!.canAttack).toBe(false); // summoning sick

    const result = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "grantKeyword",
            selector: { kind: "chosen" },
            keyword: "Charge",
          },
          sourceInstanceId: instanceId,
          controllerId: P1,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    );
    const card = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(card.keywords).toContain("Charge");
    expect(card.canAttack).toBe(true); // Charge granted mid-turn lets it act now
    expect(card.attacksRemaining).toBe(1);
    expect(result.events).toContainEqual({
      type: "KeywordGranted",
      instanceId,
      keyword: "Charge",
    });
  });

  it("grantKeyword: does not re-emit an event for a keyword already present", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("taunt-2-3"),
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "taunt-2-3",
    );

    const result = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "grantKeyword",
            selector: { kind: "chosen" },
            keyword: "Taunt",
          },
          sourceInstanceId: instanceId,
          controllerId: P1,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    );
    expect(result.events).toHaveLength(0);
  });

  it("grantKeyword: Charge does not refresh a minion that's merely exhausted (already attacked this turn), only one that's still summoning-sick", () => {
    // `grantKeyword`'s Charge handling used to key off `!card.canAttack`
    // alone — but `canAttack` also reads `false` for a minion that
    // survived summoning sickness fine and simply used its attack already
    // this turn. Granting Charge to THAT minion must not hand it a bonus
    // second attack; the fix tracks summoning sickness explicitly via
    // `CardInstance.summonedTurn` instead.
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: { ...DEFAULT_RULESET, startingMana: 2 },
      deckP1: repeatedDeck("vanilla-2-2"),
    });
    const played = playCardByDefinition(ctx, mainState, P1, "vanilla-2-2");
    const afterP1End = applyCommand(
      played.state,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    if (!afterP1End.ok) throw new Error(afterP1End.error.message);
    const afterP2End = applyCommand(
      afterP1End.state,
      { type: "EndTurn", playerId: P2 },
      ctx,
    );
    if (!afterP2End.ok) throw new Error(afterP2End.error.message);

    // P1's turn 3: no longer summoning-sick. Attack once, using up its
    // only attack for the turn.
    const attacked = applyCommand(
      afterP2End.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: played.instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(attacked.ok).toBe(true);
    if (!attacked.ok) return;
    const exhausted = attacked.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === played.instanceId,
    )!;
    expect(exhausted.canAttack).toBe(false);
    expect(exhausted.attacksRemaining).toBe(0);

    const result = resolveEffects(
      attacked.state,
      [
        {
          effect: {
            kind: "grantKeyword",
            selector: { kind: "chosen" },
            keyword: "Charge",
          },
          sourceInstanceId: played.instanceId,
          controllerId: P1,
          chosenTarget: { kind: "minion", instanceId: played.instanceId },
        },
      ],
      ctx,
    );
    const card = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === played.instanceId,
    )!;
    expect(card.keywords).toContain("Charge"); // keyword itself is still granted
    expect(card.canAttack).toBe(false); // but NOT refreshed — it already attacked
    expect(card.attacksRemaining).toBe(0);
  });

  it("sequence: chains primitives in declared order", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "vanilla-2-2",
    );

    const result = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "sequence",
            effects: [
              { kind: "dealDamage", selector: { kind: "chosen" }, amount: 1 },
              {
                kind: "buff",
                selector: { kind: "chosen" },
                attack: 1,
                health: 1,
              },
            ],
          },
          sourceInstanceId: instanceId,
          controllerId: P1,
          chosenTarget: { kind: "minion", instanceId },
        },
      ],
      ctx,
    );
    const eventTypes = result.events.map((e) => e.type);
    expect(eventTypes.indexOf("DamageDealt")).toBeLessThan(
      eventTypes.indexOf("BuffApplied"),
    );
    const card = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(getAttack(card)).toBe(3);
    expect(getHealth(card)).toBe(2); // 2 base - 1 damage + 1 buffed health
  });
});
