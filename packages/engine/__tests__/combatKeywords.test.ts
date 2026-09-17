import { describe, it, expect } from "vitest";
import { applyCommand } from "../src/engine";
import { getLegalAttackTargets } from "../src/rules/predicates";
import { DEFAULT_RULESET } from "../src/constants";
import { repeatedDeck } from "./fixtures/content";
import {
  P1,
  P2,
  freshMainPhaseMatch,
  setUpOneMinionEach,
} from "./fixtures/harness";

describe("Taunt", () => {
  it("restricts legal attack targets to Taunt minions when any are present", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP2: repeatedDeck("taunt-2-3"),
      ruleset: { ...DEFAULT_RULESET, startingMana: 2 },
    });
    // P1 passes; P2 plays their Taunt minion on P2's own turn.
    const afterP1 = applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx);
    if (!afterP1.ok) throw new Error(afterP1.error.message);
    const tauntId = afterP1.state.players[P2]!.zones.hand[0]!.instanceId;
    const afterP2Plays = applyCommand(
      afterP1.state,
      { type: "PlayCard", playerId: P2, instanceId: tauntId },
      ctx,
    );
    if (!afterP2Plays.ok) throw new Error(afterP2Plays.error.message);

    const targets = getLegalAttackTargets(afterP2Plays.state, P1);
    expect(targets).toEqual([{ kind: "minion", instanceId: tauntId }]);
  });

  it("allows any target (including hero) when the opponent has minions but none have Taunt", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP2: repeatedDeck("vanilla-2-2"),
      ruleset: { ...DEFAULT_RULESET, startingMana: 2 },
    });
    const afterP1 = applyCommand(state, { type: "EndTurn", playerId: P1 }, ctx);
    if (!afterP1.ok) throw new Error(afterP1.error.message);
    const vanillaId = afterP1.state.players[P2]!.zones.hand[0]!.instanceId;
    const afterP2Plays = applyCommand(
      afterP1.state,
      { type: "PlayCard", playerId: P2, instanceId: vanillaId },
      ctx,
    );
    if (!afterP2Plays.ok) throw new Error(afterP2Plays.error.message);

    const targets = getLegalAttackTargets(afterP2Plays.state, P1);
    expect(targets).toEqual(
      expect.arrayContaining([
        { kind: "minion", instanceId: vanillaId },
        { kind: "hero", playerId: P2 },
      ]),
    );
    expect(targets).toHaveLength(2);
  });
});

describe("Divine Shield", () => {
  it("absorbs exactly one instance of damage, then is consumed", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a3-h5"),
      deckP2: repeatedDeck("divine-shield-2-5"),
      ruleset: { ...DEFAULT_RULESET, startingMana: 2 },
    });
    const setup = setUpOneMinionEach(ctx, state);

    const shieldedBefore = setup.state.players[P2]!.zones.board.find(
      (c) => c.instanceId === setup.p2InstanceId,
    )!;
    expect(shieldedBefore.divineShieldActive).toBe(true);

    const firstHit = applyCommand(
      setup.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: setup.p1InstanceId,
        target: { kind: "minion", instanceId: setup.p2InstanceId },
      },
      ctx,
    );
    expect(firstHit.ok).toBe(true);
    if (!firstHit.ok) return;
    const afterFirstHit = firstHit.state.players[P2]!.zones.board.find(
      (c) => c.instanceId === setup.p2InstanceId,
    )!;
    expect(afterFirstHit.divineShieldActive).toBe(false);
    expect(afterFirstHit.damageTaken).toBe(0); // fully absorbed
    expect(firstHit.events).toContainEqual(
      expect.objectContaining({
        type: "DamageDealt",
        absorbedByDivineShield: true,
        amount: 0,
      }),
    );

    // Attacker needs to attack again — cycle a full round so it's no longer
    // exhausted, then the shield is gone and real damage applies.
    const afterP1End = applyCommand(
      firstHit.state,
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

    const secondHit = applyCommand(
      afterP2End.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: setup.p1InstanceId,
        target: { kind: "minion", instanceId: setup.p2InstanceId },
      },
      ctx,
    );
    expect(secondHit.ok).toBe(true);
    if (!secondHit.ok) return;
    const afterSecondHit = secondHit.state.players[P2]!.zones.board.find(
      (c) => c.instanceId === setup.p2InstanceId,
    )!;
    expect(afterSecondHit.damageTaken).toBe(3); // real damage now applies
  });
});

describe("Windfury", () => {
  it("grants two attacks per turn", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("charge-windfury-4-4"),
      ruleset: { ...DEFAULT_RULESET, startingMana: 10, startingHandSize: 5 },
    });
    const instanceId = state.players[P1]!.zones.hand[0]!.instanceId;
    const played = applyCommand(
      state,
      { type: "PlayCard", playerId: P1, instanceId },
      ctx,
    );
    expect(played.ok).toBe(true);
    if (!played.ok) return;
    const summoned = played.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(summoned.canAttack).toBe(true); // Charge
    expect(summoned.attacksRemaining).toBe(2); // Windfury

    const firstAttack = applyCommand(
      played.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(firstAttack.ok).toBe(true);
    if (!firstAttack.ok) return;
    const afterFirst = firstAttack.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(afterFirst.attacksRemaining).toBe(1);
    expect(afterFirst.canAttack).toBe(true);

    const secondAttack = applyCommand(
      firstAttack.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(secondAttack.ok).toBe(true);
    if (!secondAttack.ok) return;
    expect(secondAttack.state.players[P2]!.heroHealth).toBe(30 - 4 - 4);

    const thirdAttack = applyCommand(
      secondAttack.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(thirdAttack).toMatchObject({
      ok: false,
      error: { code: "ATTACKER_CANNOT_ACT" },
    });
  });
});

describe("Charge", () => {
  it("lets a creature attack the same turn it is played", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a3-h3-charge"),
    });
    const instanceId = state.players[P1]!.zones.hand[0]!.instanceId;
    const played = applyCommand(
      state,
      { type: "PlayCard", playerId: P1, instanceId },
      ctx,
    );
    expect(played.ok).toBe(true);
    if (!played.ok) return;

    const result = applyCommand(
      played.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.players[P2]!.heroHealth).toBe(27); // 30 - 3
  });
});
