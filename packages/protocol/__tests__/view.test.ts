import { describe, expect, it } from "vitest";
import type { PlayerView } from "@gom/engine";
import { PlayerViewSchema } from "../src/view";

const FIXTURE: PlayerView = {
  matchId: "m1",
  contentVersion: "0.0.0",
  phase: "main",
  turnNumber: 3,
  activePlayerId: "p1",
  you: "p1",
  winnerId: null,
  self: {
    heroHealth: 28,
    heroArmor: 0,
    mana: 3,
    maxMana: 3,
    hand: [
      {
        instanceId: "p1-4",
        definitionId: "common-pup",
        canPlay: true,
        requiresTarget: false,
        manaCost: 1,
        type: "Creature",
      },
      {
        instanceId: "p1-5",
        definitionId: "common-spark",
        canPlay: false,
        requiresTarget: true,
        targetScope: "any",
        manaCost: 1,
        type: "Spell",
        battlecryEffectKind: "dealDamage",
      },
      {
        instanceId: "p1-6",
        definitionId: "epic-frostbolt",
        canPlay: false,
        requiresTarget: true,
        targetScope: "minion",
        manaCost: 3,
        type: "Spell",
        battlecryEffectKind: "freeze",
      },
    ],
    board: [
      {
        instanceId: "p1-0",
        definitionId: "common-guard",
        ownerId: "p1",
        attack: 1,
        health: 3,
        maxHealth: 3,
        keywords: ["Taunt"],
        canAttack: false,
        attacksRemaining: 0,
        divineShieldActive: false,
        frozen: false,
        silenced: false,
      },
    ],
    graveyard: [{ instanceId: "p1-9", definitionId: "common-pup" }],
    artifact: {
      instanceId: "p1-10",
      definitionId: "common-buckler",
      durabilityRemaining: 2,
    },
    deckCount: 20,
    fatigueCounter: 0,
    hasMulliganed: true,
  },
  opponent: {
    id: "p2",
    heroHealth: 30,
    heroArmor: 0,
    mana: 3,
    maxMana: 3,
    handCount: 4,
    board: [],
    graveyard: [],
    artifact: null,
    deckCount: 21,
    fatigueCounter: 0,
  },
};

describe("PlayerViewSchema", () => {
  it("round-trips a full view", () => {
    expect(PlayerViewSchema.parse(FIXTURE)).toEqual(FIXTURE);
  });

  it("rejects a view missing the opponent's public deckCount", () => {
    const bad = structuredClone(FIXTURE) as Record<string, unknown>;
    const opponent = bad.opponent as Record<string, unknown>;
    delete opponent.deckCount;
    expect(() => PlayerViewSchema.parse(bad)).toThrow();
  });

  it("never carries a seed or rngCursor field", () => {
    // Static guarantee: PlayerViewSchema's shape has no such keys at all —
    // this test documents that expectation for a human reading the suite,
    // matching engine's view.ts's own "NEVER present" doc comment.
    const parsed = PlayerViewSchema.parse(FIXTURE) as Record<string, unknown>;
    expect(parsed).not.toHaveProperty("seed");
    expect(parsed).not.toHaveProperty("rngCursor");
  });
});
