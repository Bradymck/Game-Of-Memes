import { describe, it, expect } from "vitest";
import { applyCommand, legalCommands } from "../src/engine";
import { checkAttack, getLegalAttackTargets } from "../src/rules/predicates";
import { resolveEffects } from "../src/effects/resolveQueue";
import { getEffectiveHealth, isEffectivelyDead } from "../src/effects/auras";
import { DEFAULT_RULESET } from "../src/constants";
import { repeatedDeck, cycledDeck } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  playCardByDefinition,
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

    const targets = getLegalAttackTargets(afterP2Plays.state, P1, ctx);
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

    const targets = getLegalAttackTargets(afterP2Plays.state, P1, ctx);
    expect(targets).toEqual(
      expect.arrayContaining([
        { kind: "minion", instanceId: vanillaId },
        { kind: "hero", playerId: P2 },
      ]),
    );
    expect(targets).toHaveLength(2);
  });

  it("stays enforced against a hero-attack once an aura is the only thing keeping the Taunt minion alive", () => {
    // Reviewer's repro: `hasEnemyTaunt` used to filter Taunt minions with
    // `rules/stats.ts::isDead` (base stats only, aura-blind). A Taunt
    // minion whose base health has been fully consumed by damage, but
    // which is still alive thanks to a live `+0/+2` aura, read as "dead"
    // under that check — so `hasEnemyTaunt` reported no Taunt at all and
    // attacking the hero directly became legal straight through it.
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("m-a5-h10"),
      deckP2: cycledDeck([
        "aura-plus0-plus2-self",
        "battlecry-grant-taunt-self",
      ]),
    });

    const p1Played = playCardByDefinition(ctx, mainState, P1, "m-a5-h10");
    const afterP1End = applyCommand(
      p1Played.state,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    if (!afterP1End.ok) throw new Error(afterP1End.error.message);

    const auraSource = playCardByDefinition(
      ctx,
      afterP1End.state,
      P2,
      "aura-plus0-plus2-self",
    );
    const tauntMinion = playCardByDefinition(
      ctx,
      auraSource.state,
      P2,
      "battlecry-grant-taunt-self",
    );
    const afterP2End = applyCommand(
      tauntMinion.state,
      { type: "EndTurn", playerId: P2 },
      ctx,
    );
    if (!afterP2End.ok) throw new Error(afterP2End.error.message);

    // "battlecry-grant-taunt-self" is base 1/4. 4 damage brings its BASE
    // health to exactly 0 — the old, aura-blind check would call this
    // dead — but the +0/+2 aura keeps its EFFECTIVE health at 2.
    const damaged = resolveEffects(
      afterP2End.state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 4,
          },
          sourceInstanceId: "n/a",
          controllerId: P1,
          chosenTarget: {
            kind: "minion",
            instanceId: tauntMinion.instanceId,
          },
        },
      ],
      ctx,
    ).state;
    expect(getEffectiveHealth(damaged, tauntMinion.instanceId, ctx)).toBe(2);
    expect(
      damaged.players[P2]!.zones.board.some(
        (c) => c.instanceId === tauntMinion.instanceId,
      ),
    ).toBe(true); // still alive and on the board

    // `getLegalAttackTargets` and `checkAttack` must agree: only the live
    // Taunt minion is a legal target, and attacking the hero directly is
    // rejected with TAUNT_ACTIVE, not silently allowed.
    expect(getLegalAttackTargets(damaged, P1, ctx)).toEqual([
      { kind: "minion", instanceId: tauntMinion.instanceId },
    ]);

    const heroAttack = applyCommand(
      damaged,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: p1Played.instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(heroAttack).toMatchObject({
      ok: false,
      error: { code: "TAUNT_ACTIVE" },
    });
  });
});

describe("checkAttack / getLegalAttackTargets agreement on effectively-dead targets", () => {
  it("checkAttack rejects a minion target that is effectively dead, matching getLegalAttackTargets", () => {
    // Reviewer's repro: `getLegalAttackTargets` filters candidate targets
    // through the aura-aware `isEffectivelyDead`, but `checkAttack`'s
    // minion-target branch never re-checked it — only "is this instance
    // still physically on the opponent's board" and Taunt. Effective
    // health can drop to zero the instant an aura source leaves, one full
    // step BEFORE the next death sweep physically removes the corpse (see
    // `effects/auras.ts::isEffectivelyDead`'s own doc comment). In that
    // one-step window the two functions disagreed: a client offered a
    // target list without this one, but a directly-issued `Attack`
    // command against it would have been silently accepted.
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: cycledDeck(["aura-plus0-plus2-self", "m-a1-h3"]),
      deckP2: repeatedDeck("charge-3-3"),
    });

    const auraSource = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "aura-plus0-plus2-self",
    );
    const ally = playCardByDefinition(ctx, auraSource.state, P1, "m-a1-h3");
    const afterP1End = applyCommand(
      ally.state,
      { type: "EndTurn", playerId: P1 },
      ctx,
    );
    if (!afterP1End.ok) throw new Error(afterP1End.error.message);
    const attacker = playCardByDefinition(
      ctx,
      afterP1End.state,
      P2,
      "charge-3-3",
    );

    // Base 1/3 + the +0/+2 aura = effective max health 5; 4 damage leaves
    // it at effective health 1 while the aura holds — alive, matching
    // `aurasAndDeathSweep.test.ts`'s identical setup.
    const damaged = resolveEffects(
      attacker.state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 4,
          },
          sourceInstanceId: "n/a",
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId: ally.instanceId },
        },
      ],
      ctx,
    ).state;
    expect(getEffectiveHealth(damaged, ally.instanceId, ctx)).toBe(1);

    // Splice the aura source off P1's board directly (test-only
    // tampering — nothing in the real engine leaves a corpse un-swept
    // like this; the point is to freeze the one-step window between
    // "effective health dropped to/below zero" and "the next sweep
    // physically removes it" so both predicates can be compared against
    // the exact same state). The ally is still physically on the board,
    // untouched, but its effective max health is now back to base (3),
    // below its 4 damage taken.
    const auraGone = {
      ...damaged,
      players: {
        ...damaged.players,
        [P1]: {
          ...damaged.players[P1]!,
          zones: {
            ...damaged.players[P1]!.zones,
            board: damaged.players[P1]!.zones.board.filter(
              (c) => c.instanceId !== auraSource.instanceId,
            ),
          },
        },
      },
    };
    expect(isEffectivelyDead(auraGone, ally.instanceId, ctx)).toBe(true);
    expect(
      auraGone.players[P1]!.zones.board.some(
        (c) => c.instanceId === ally.instanceId,
      ),
    ).toBe(true); // still physically on the board — the sweep hasn't run

    expect(getLegalAttackTargets(auraGone, P2, ctx)).not.toContainEqual({
      kind: "minion",
      instanceId: ally.instanceId,
    });

    const result = checkAttack(
      auraGone,
      P2,
      attacker.instanceId,
      { kind: "minion", instanceId: ally.instanceId },
      ctx,
    );
    expect(result.legal).toBe(false);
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

describe("Zero-attack minions", () => {
  it("cannot attack, even when otherwise ready (not frozen, not exhausted)", () => {
    // `checkAttack` and `legalCommands` used to gate attack eligibility on
    // frozen/attacksRemaining/canAttack only — a 0-attack minion (a real,
    // fielded fixture: "m-a0-h5") satisfied all three and could still
    // issue a (harmless but nonsensical) Attack command.
    const { ctx, state: mainState } = freshMainPhaseMatch({
      deckP1: repeatedDeck("m-a0-h5"),
    });
    const played = playCardByDefinition(ctx, mainState, P1, "m-a0-h5");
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

    const readyCard = afterP2End.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === played.instanceId,
    )!;
    expect(readyCard.frozen).toBe(false);
    expect(readyCard.attacksRemaining).toBeGreaterThan(0);
    expect(readyCard.canAttack).toBe(true); // "ready" by every OTHER gate

    const result = applyCommand(
      afterP2End.state,
      {
        type: "Attack",
        playerId: P1,
        attackerInstanceId: played.instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "ATTACKER_CANNOT_ACT" },
    });

    // `legalCommands` must agree — it must never offer an Attack for this
    // instance either.
    const legal = legalCommands(afterP2End.state, P1, ctx);
    expect(
      legal.some(
        (c) =>
          c.type === "Attack" && c.attackerInstanceId === played.instanceId,
      ),
    ).toBe(false);
  });
});
