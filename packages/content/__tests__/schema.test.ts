import { describe, expect, it } from "vitest";
import {
  CardDefinitionSchema,
  CardInstanceSchema,
  parseCardDefinition,
  parseCardInstance,
} from "../src/schema";

const VALID_CREATURE = {
  id: "test/creature-1",
  name: "Test Creature",
  type: "Creature" as const,
  manaCost: 3,
  attack: 3,
  health: 4,
  keywords: ["Taunt"] as const,
  effects: [
    {
      trigger: { kind: "deathrattle" as const },
      effect: {
        kind: "dealDamage" as const,
        selector: { kind: "randomEnemyMinion" as const },
        amount: 2,
      },
    },
  ],
  rarity: "Rare" as const,
  metadata: { image: "/placeholder.svg", ticker: "$TEST" },
};

describe("CardDefinitionSchema", () => {
  it("parses a valid Creature definition", () => {
    const result = CardDefinitionSchema.parse(VALID_CREATURE);
    expect(result).toEqual(VALID_CREATURE);
  });

  it("parses a nested sequence effect (recursive schema)", () => {
    const withSequence = {
      ...VALID_CREATURE,
      effects: [
        {
          trigger: { kind: "battlecry" as const },
          effect: {
            kind: "sequence" as const,
            effects: [
              {
                kind: "heal" as const,
                selector: { kind: "heroSelf" as const },
                amount: 1,
              },
              {
                kind: "draw" as const,
                side: "self" as const,
                amount: 1,
              },
            ],
          },
        },
      ],
    };
    expect(() => CardDefinitionSchema.parse(withSequence)).not.toThrow();
  });

  it("rejects an unknown rarity", () => {
    const bad = { ...VALID_CREATURE, rarity: "Ultra" };
    expect(() => parseCardDefinition(bad)).toThrow();
  });

  it("rejects an unknown effect primitive kind", () => {
    const bad = {
      ...VALID_CREATURE,
      effects: [
        {
          trigger: { kind: "battlecry" as const },
          effect: { kind: "teleport", selector: { kind: "chosen" } },
        },
      ],
    };
    expect(() => parseCardDefinition(bad)).toThrow();
  });

  it("rejects a negative manaCost", () => {
    const bad = { ...VALID_CREATURE, manaCost: -1 };
    expect(() => parseCardDefinition(bad)).toThrow();
  });

  it("allows Spell/Artifact-only fields to be absent for a Creature-shaped Spell", () => {
    const spell = {
      id: "test/spell-1",
      name: "Test Spell",
      type: "Spell" as const,
      manaCost: 2,
      keywords: [],
      effects: [],
      rarity: "Common" as const,
      metadata: { image: "/placeholder.svg", ticker: "$TEST" },
    };
    expect(() => parseCardDefinition(spell)).not.toThrow();
  });
});

describe("CardInstanceSchema", () => {
  const VALID_INSTANCE = {
    contractAddress: "0x1234567890123456789012345678901234567890",
    chainId: 8453 as const,
    tokenId: "42",
    definitionId: "legacy/0x1234-42",
    contentVersion: "0.0.0-legacy",
  };

  it("parses a minimal instance with only required fields", () => {
    expect(() => parseCardInstance(VALID_INSTANCE)).not.toThrow();
  });

  it("parses an instance with wear, foil, and instanceArt", () => {
    const full = {
      ...VALID_INSTANCE,
      wear: "Field-Tested",
      foil: true,
      instanceArt: { image: "https://example.test/art.png", name: "Rare Pepe" },
    };
    expect(() => CardInstanceSchema.parse(full)).not.toThrow();
  });

  it("rejects a chainId other than 8453", () => {
    const bad = { ...VALID_INSTANCE, chainId: 1 };
    expect(() => parseCardInstance(bad)).toThrow();
  });

  it("rejects a missing definitionId", () => {
    const { definitionId: _definitionId, ...rest } = VALID_INSTANCE;
    expect(() => parseCardInstance(rest)).toThrow();
  });
});
