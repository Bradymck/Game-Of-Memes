import { describe, expect, it } from "vitest";
import type { MinionView, PlayerView } from "@gom/engine";
import { isLegalTarget, legalTargetsFor, targetsEqual } from "../targeting";

function makeMinion(overrides: Partial<MinionView> = {}): MinionView {
  return {
    instanceId: "m",
    definitionId: "def",
    ownerId: "human",
    attack: 2,
    health: 2,
    maxHealth: 2,
    keywords: [],
    canAttack: true,
    attacksRemaining: 1,
    divineShieldActive: false,
    frozen: false,
    silenced: false,
    ...overrides,
  };
}

/**
 * A hand-crafted, realistic mid-match `PlayerView` at the "main" phase —
 * legitimate to construct directly (this IS the public view contract, the
 * same fixture style `animationQueue.test.ts` uses for its own `PlayerView`
 * fixtures), so `legalTargetsFor`/`isLegalTarget` exercise the REAL
 * `@gom/ai` `buildCandidates` + `isLegalFromView` machinery, not a mock.
 */
function makeView(overrides: Partial<PlayerView> = {}): PlayerView {
  return {
    matchId: "m1",
    contentVersion: "0.0.0-test",
    phase: "main",
    turnNumber: 3,
    activePlayerId: "human",
    you: "human",
    winnerId: null,
    self: {
      heroHealth: 30,
      heroArmor: 0,
      mana: 5,
      maxMana: 5,
      hand: [
        {
          instanceId: "targeted-spell",
          definitionId: "spell-def",
          canPlay: true,
          requiresTarget: true,
          manaCost: 1,
          type: "Spell",
          battlecryEffectKind: "dealDamage",
        },
      ],
      board: [
        makeMinion({
          instanceId: "self-attacker",
          ownerId: "human",
          canAttack: true,
        }),
      ],
      graveyard: [],
      artifact: null,
      deckCount: 20,
      fatigueCounter: 0,
      hasMulliganed: true,
    },
    opponent: {
      id: "ai",
      heroHealth: 25,
      heroArmor: 0,
      mana: 5,
      maxMana: 5,
      handCount: 3,
      board: [
        makeMinion({
          instanceId: "enemy-minion",
          ownerId: "ai",
          canAttack: false,
        }),
      ],
      graveyard: [],
      artifact: null,
      deckCount: 19,
      fatigueCounter: 0,
    },
    ...overrides,
  };
}

describe("targetsEqual", () => {
  it("matches heroes by playerId", () => {
    expect(
      targetsEqual(
        { kind: "hero", playerId: "human" },
        { kind: "hero", playerId: "human" },
      ),
    ).toBe(true);
    expect(
      targetsEqual(
        { kind: "hero", playerId: "human" },
        { kind: "hero", playerId: "ai" },
      ),
    ).toBe(false);
  });

  it("matches minions by instanceId", () => {
    expect(
      targetsEqual(
        { kind: "minion", instanceId: "a" },
        { kind: "minion", instanceId: "a" },
      ),
    ).toBe(true);
  });

  it("never matches a hero against a minion", () => {
    expect(
      targetsEqual(
        { kind: "hero", playerId: "human" },
        { kind: "minion", instanceId: "human" },
      ),
    ).toBe(false);
  });
});

describe("legalTargetsFor", () => {
  it("returns nothing when no targeting state is active", () => {
    expect(legalTargetsFor(makeView(), null)).toEqual([]);
  });

  it("a targeted spell can hit either hero and any board minion", () => {
    const view = makeView();
    const targets = legalTargetsFor(view, {
      kind: "playCard",
      instanceId: "targeted-spell",
    });

    expect(targets).toContainEqual({ kind: "hero", playerId: "human" });
    expect(targets).toContainEqual({ kind: "hero", playerId: "ai" });
    expect(targets).toContainEqual({
      kind: "minion",
      instanceId: "self-attacker",
    });
    expect(targets).toContainEqual({
      kind: "minion",
      instanceId: "enemy-minion",
    });
    expect(targets).toHaveLength(4);
  });

  it("an attacker's legal targets are the opponent's hero and board only", () => {
    const view = makeView();
    const targets = legalTargetsFor(view, {
      kind: "attack",
      attackerInstanceId: "self-attacker",
    });

    expect(targets).toContainEqual({ kind: "hero", playerId: "ai" });
    expect(targets).toContainEqual({
      kind: "minion",
      instanceId: "enemy-minion",
    });
    // Never your own hero or your own board.
    expect(targets).not.toContainEqual({ kind: "hero", playerId: "human" });
    expect(targets).not.toContainEqual({
      kind: "minion",
      instanceId: "self-attacker",
    });
  });

  it("returns nothing for an attacker id that isn't actually a ready attacker", () => {
    const view = makeView({
      self: {
        ...makeView().self,
        board: [
          makeMinion({
            instanceId: "sick",
            ownerId: "human",
            canAttack: false,
          }),
        ],
      },
    });
    expect(
      legalTargetsFor(view, { kind: "attack", attackerInstanceId: "sick" }),
    ).toEqual([]);
  });
});

describe("isLegalTarget", () => {
  it("is true for a target inside legalTargetsFor and false otherwise", () => {
    const view = makeView();
    const state = {
      kind: "attack" as const,
      attackerInstanceId: "self-attacker",
    };

    expect(isLegalTarget(view, state, { kind: "hero", playerId: "ai" })).toBe(
      true,
    );
    expect(
      isLegalTarget(view, state, { kind: "hero", playerId: "human" }),
    ).toBe(false);
  });
});
