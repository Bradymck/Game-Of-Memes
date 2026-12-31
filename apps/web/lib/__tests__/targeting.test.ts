import { describe, expect, it } from "vitest";
import {
  DEFAULT_RULESET,
  applyCommand,
  createMatch,
  legalCommands as engineLegalCommands,
  view as engineView,
  type MinionView,
  type PlayerView,
} from "@gom/engine";
import { STARTER_SET, createRegistry } from "@gom/content";
import { buildCandidates } from "@gom/ai";
import {
  canAttackInstance,
  canPlayInstance,
  handCardActivationOutcome,
  heroClickOutcome,
  isLegalTarget,
  legalTargetsFor,
  targetsEqual,
  unplayableReasonForCard,
} from "../targeting";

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
 * fixtures). Each test below runs it through the REAL `@gom/ai`
 * `buildCandidates` (which itself only ever returns `isLegalFromView`-
 * approved commands) to get the `Command[]` `legalTargetsFor`/
 * `isLegalTarget`/`canPlayInstance`/`canAttackInstance` now take directly —
 * mirroring exactly what `game-board.tsx` is required to pass them
 * (`useLocalMatch`'s AUTHORITATIVE `legalCommands`, never a `PlayerView`
 * that might be animation-lagged).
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
    expect(legalTargetsFor(buildCandidates(makeView()), null)).toEqual([]);
  });

  it("a targeted spell can hit either hero and any board minion", () => {
    const legal = buildCandidates(makeView());
    const targets = legalTargetsFor(legal, {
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
    const legal = buildCandidates(makeView());
    const targets = legalTargetsFor(legal, {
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
      legalTargetsFor(buildCandidates(view), {
        kind: "attack",
        attackerInstanceId: "sick",
      }),
    ).toEqual([]);
  });
});

describe("isLegalTarget", () => {
  it("is true for a target inside legalTargetsFor and false otherwise", () => {
    const legal = buildCandidates(makeView());
    const state = {
      kind: "attack" as const,
      attackerInstanceId: "self-attacker",
    };

    expect(isLegalTarget(legal, state, { kind: "hero", playerId: "ai" })).toBe(
      true,
    );
    expect(
      isLegalTarget(legal, state, { kind: "hero", playerId: "human" }),
    ).toBe(false);
  });
});

describe("canPlayInstance", () => {
  it("is true for a hand instance with at least one legal PlayCard command", () => {
    const legal = buildCandidates(makeView());
    expect(canPlayInstance(legal, "targeted-spell")).toBe(true);
  });

  it("is false for an instance with no legal PlayCard command", () => {
    const legal = buildCandidates(makeView());
    expect(canPlayInstance(legal, "not-in-hand")).toBe(false);
  });

  it("reflects whatever command list it's given, not any flag on a view — the caller decides authoritative vs. displayed", () => {
    // `canPlayInstance` is a pure function of its `legalCommands` argument:
    // pass it a list that no longer contains the card's PlayCard variant
    // (e.g. because the AUTHORITATIVE state moved on) and it correctly
    // says no, even though nothing here touches a `CardInstanceView`.
    const legalWithout = buildCandidates(makeView()).filter(
      (c) => !(c.type === "PlayCard" && c.instanceId === "targeted-spell"),
    );
    expect(canPlayInstance(legalWithout, "targeted-spell")).toBe(false);
  });
});

describe("canAttackInstance", () => {
  it("is true for a board minion with a legal Attack command", () => {
    const legal = buildCandidates(makeView());
    expect(canAttackInstance(legal, "self-attacker")).toBe(true);
  });

  it("is false for a minion with no legal Attack command (e.g. summoning sick)", () => {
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
    expect(canAttackInstance(buildCandidates(view), "sick")).toBe(false);
  });
});

// N3 (phase 3 review): `game-board.tsx`'s `handleActivateHandCard` and
// `handleHeroClick` used to `return` silently on these exact conditions,
// with no feedback the click even registered. These two decisions moved
// here (as pure, `PrivyProvider`-free functions `game-board.tsx` now just
// calls and toasts) specifically so the fix is testable at all — that
// component can't be rendered in a unit test (see `rejectionToast.ts`'s
// doc comment).
describe("handCardActivationOutcome", () => {
  it("is ok for an instance with a legal PlayCard command", () => {
    const legal = buildCandidates(makeView());
    expect(handCardActivationOutcome(legal, "targeted-spell")).toEqual({
      kind: "ok",
    });
  });

  it("is a rejection, not a silent no-op, for an instance with no legal PlayCard command", () => {
    const legal = buildCandidates(makeView());
    const outcome = handCardActivationOutcome(legal, "not-in-hand");
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind === "rejected") {
      expect(outcome.code).toBe("NOT_PLAYABLE");
      expect(outcome.message.length).toBeGreaterThan(0);
    }
  });
});

describe("heroClickOutcome", () => {
  it("is idle (not a rejection) when nothing is being targeted", () => {
    const legal = buildCandidates(makeView());
    expect(
      heroClickOutcome(legal, null, { kind: "hero", playerId: "ai" }),
    ).toEqual({ kind: "idle" });
  });

  it("is legal, carrying the targeting state, for a legal attack target", () => {
    const legal = buildCandidates(makeView());
    const state = {
      kind: "attack" as const,
      attackerInstanceId: "self-attacker",
    };
    expect(
      heroClickOutcome(legal, state, { kind: "hero", playerId: "ai" }),
    ).toEqual({ kind: "legal", targeting: state });
  });

  it("is a rejection, not a silent no-op, for an illegal target while targeting is active", () => {
    const legal = buildCandidates(makeView());
    const state = {
      kind: "attack" as const,
      attackerInstanceId: "self-attacker",
    };
    // Attacking never legally targets your OWN hero.
    const outcome = heroClickOutcome(legal, state, {
      kind: "hero",
      playerId: "human",
    });
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind === "rejected") {
      expect(outcome.code).toBe("ILLEGAL_TARGET");
      expect(outcome.message.length).toBeGreaterThan(0);
    }
  });
});

describe("minion-only spell targeting and unplayable reason", () => {
  it("marks Frostbolt and Blessing of Gains unplayable with a clear reason on an empty board, and excludes heroes when minions exist", () => {
    const registry = createRegistry(STARTER_SET);
    const ctx = { content: registry };
    const ruleset = {
      ...DEFAULT_RULESET,
      mulliganEnabled: false,
      startingMana: 5,
      maxMana: 5,
      deckSize: 6,
      startingHandSize: 6,
      drawPerTurn: 0,
    };
    const deck = [
      "epic-frostbolt",
      "epic-blessing",
      "common-spark",
      "common-pup",
      "common-pup",
      "common-pup",
    ];
    const created = createMatch(
      {
        matchId: "minion-only-ui-test",
        seed: "minion-only-ui-seed",
        ruleset,
        players: [
          { id: "p1", deck },
          { id: "p2", deck },
        ],
      },
      ctx,
    );
    const active = created.state.activePlayerId;
    const other = active === "p1" ? "p2" : "p1";

    const emptyView = engineView(created.state, active, ctx);
    const emptyLegal = engineLegalCommands(created.state, active, ctx);

    const frostbolt = emptyView.self.hand.find(
      (c) => c.definitionId === "epic-frostbolt",
    )!;
    const blessing = emptyView.self.hand.find(
      (c) => c.definitionId === "epic-blessing",
    )!;
    const spark = emptyView.self.hand.find(
      (c) => c.definitionId === "common-spark",
    )!;

    // On an empty board: Frostbolt & Blessing are unplayable and explain why;
    // Static Spark (dealDamage) stays playable on heroes.
    expect(canPlayInstance(emptyLegal, frostbolt.instanceId)).toBe(false);
    expect(canPlayInstance(emptyLegal, blessing.instanceId)).toBe(false);
    expect(canPlayInstance(emptyLegal, spark.instanceId)).toBe(true);

    expect(unplayableReasonForCard(emptyView, frostbolt, false)).toBe(
      "Needs a minion on the board.",
    );
    expect(unplayableReasonForCard(emptyView, blessing, false)).toBe(
      "Needs a minion on the board.",
    );
    expect(unplayableReasonForCard(emptyView, spark, true)).toBeUndefined();

    expect(
      handCardActivationOutcome(emptyLegal, frostbolt.instanceId, emptyView),
    ).toEqual({
      kind: "rejected",
      code: "NO_VALID_TARGET",
      message: "Needs a minion on the board.",
    });

    // Play a minion: now Frostbolt is playable, targets ONLY the minion (never
    // a hero), and clicking a hero explains that it can only target a minion.
    const pup = emptyView.self.hand.find(
      (c) => c.definitionId === "common-pup",
    )!;
    const afterPup = applyCommand(
      created.state,
      { type: "PlayCard", playerId: active, instanceId: pup.instanceId },
      ctx,
    );
    if (!afterPup.ok) throw new Error("setup failed");

    const boardView = engineView(afterPup.state, active, ctx);
    const boardLegal = engineLegalCommands(afterPup.state, active, ctx);
    expect(canPlayInstance(boardLegal, frostbolt.instanceId)).toBe(true);
    expect(
      legalTargetsFor(boardLegal, {
        kind: "playCard",
        instanceId: frostbolt.instanceId,
      }),
    ).toEqual([{ kind: "minion", instanceId: pup.instanceId }]);

    expect(
      heroClickOutcome(
        boardLegal,
        { kind: "playCard", instanceId: frostbolt.instanceId },
        { kind: "hero", playerId: other },
        boardView,
      ),
    ).toEqual({
      kind: "rejected",
      code: "ILLEGAL_TARGET",
      message: "That card can only target a minion.",
    });
  });
});
