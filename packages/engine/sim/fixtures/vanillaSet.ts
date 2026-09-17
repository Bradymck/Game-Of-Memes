import type { CardDefinition } from "../../src/types/cards";
import type { CardEffectBinding } from "../../src/types/effects";

/**
 * ~40 plain-data card definitions spanning Creature/Spell/Artifact and all
 * five rarities, built entirely from the stage-2 vocabulary
 * (`packages/engine/src/types/effects.ts`'s primitives/selectors/triggers
 * and `types/cards.ts`'s keywords) — nothing here is engine-internal or
 * platform-specific, this file is as "library-safe" as the engine itself.
 *
 * This is `sim/aiVsAi.ts`'s only content source today, and per the plan's
 * own framing ("this doubles as an early stand-in for the content
 * package's starter set") it deliberately mirrors the SHAPE
 * `packages/content`'s eventual classifier output will have: Taunt present
 * at low rarity, a keyword-heavier tail at high rarity, spells/artifacts
 * with real (if simple) effects rather than vanilla stat sticks only.
 *
 * NOT wired into the shipped library surface (`src/index.ts`'s barrel) —
 * `sim/*` is dev/ops tooling for the headless AI-vs-AI harness and its CLI,
 * exactly like `packages/engine/scripts/make-golden.ts` isn't either.
 */

function creature(
  id: string,
  rarity: CardDefinition["rarity"],
  manaCost: number,
  attack: number,
  health: number,
  keywords: CardDefinition["keywords"] = [],
  effects: CardEffectBinding[] = [],
): CardDefinition {
  return {
    id,
    name: id,
    type: "Creature",
    manaCost,
    attack,
    health,
    keywords,
    effects,
    rarity,
    metadata: { image: "", ticker: "$VANILLA" },
  };
}

function spell(
  id: string,
  rarity: CardDefinition["rarity"],
  manaCost: number,
  effects: CardEffectBinding[] = [],
): CardDefinition {
  return {
    id,
    name: id,
    type: "Spell",
    manaCost,
    keywords: [],
    effects,
    rarity,
    metadata: { image: "", ticker: "$VANILLA" },
  };
}

function artifact(
  id: string,
  rarity: CardDefinition["rarity"],
  manaCost: number,
  durability: number,
  effects: CardEffectBinding[] = [],
): CardDefinition {
  return {
    id,
    name: id,
    type: "Artifact",
    manaCost,
    durability,
    keywords: [],
    effects,
    rarity,
    metadata: { image: "", ticker: "$VANILLA" },
  };
}

const CREATURES: CardDefinition[] = [
  // --- Common (4) --------------------------------------------------------
  creature("common-pup", "Common", 1, 1, 1),
  creature("common-slime", "Common", 2, 2, 2),
  creature("common-guard", "Common", 2, 1, 3, ["Taunt"]),
  creature("common-scout", "Common", 1, 2, 1, ["Charge"]),

  // --- Rare (5) ------------------------------------------------------------
  creature("rare-brawler", "Rare", 3, 4, 3),
  creature("rare-sentinel", "Rare", 3, 2, 5, ["Taunt"]),
  creature("rare-raider", "Rare", 3, 4, 2, ["Charge"]),
  creature("rare-templar", "Rare", 3, 3, 4, ["DivineShield"]),
  creature(
    "rare-shaman",
    "Rare",
    3,
    3,
    3,
    [],
    [
      {
        trigger: { kind: "deathrattle" },
        effect: {
          kind: "dealDamage",
          selector: { kind: "randomEnemyMinion" },
          amount: 2,
        },
      },
    ],
  ),

  // --- Epic (4) --------------------------------------------------------
  creature("epic-golem", "Epic", 5, 5, 6),
  creature("epic-warden", "Epic", 5, 3, 8, ["Taunt"]),
  creature("epic-berserker", "Epic", 5, 6, 4, ["Charge"]),
  creature("epic-paladin", "Epic", 5, 4, 6, ["DivineShield"]),

  // --- Legendary (4) --------------------------------------------------------
  creature("legendary-titan", "Legendary", 7, 7, 8),
  creature("legendary-colossus", "Legendary", 7, 6, 9, ["Taunt"]),
  creature(
    "legendary-phoenix",
    "Legendary",
    7,
    7,
    6,
    ["DivineShield"],
    [
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "heal", selector: { kind: "heroSelf" }, amount: 3 },
      },
    ],
  ),
  creature(
    "legendary-emberwing",
    "Legendary",
    6,
    5,
    5,
    ["Charge"],
    [
      {
        trigger: { kind: "deathrattle" },
        effect: {
          kind: "dealDamage",
          selector: { kind: "heroOpponent" },
          amount: 3,
        },
      },
    ],
  ),

  // --- Mythic (3) --------------------------------------------------------
  creature("mythic-worldeater", "Mythic", 9, 9, 9, ["Windfury"]),
  creature("mythic-overlord", "Mythic", 9, 8, 9, ["Taunt", "DivineShield"]),
  creature(
    "mythic-archivist",
    "Mythic",
    4,
    4,
    5,
    [],
    [
      {
        trigger: { kind: "turnStart", side: "self" },
        effect: { kind: "heal", selector: { kind: "heroSelf" }, amount: 1 },
      },
    ],
  ),
];

const SPELLS: CardDefinition[] = [
  spell("common-spark", "Common", 1, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 2 },
    },
  ]),
  spell("common-mend", "Common", 1, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "heal", selector: { kind: "chosen" }, amount: 3 },
    },
  ]),
  spell("common-quickdraw", "Common", 1, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "draw", side: "self", amount: 1 },
    },
  ]),
  spell("rare-fireball", "Rare", 4, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 5 },
    },
  ]),
  spell("rare-renew", "Rare", 3, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "heal", selector: { kind: "chosen" }, amount: 6 },
    },
  ]),
  spell("rare-reinforcements", "Rare", 2, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "summon",
        side: "self",
        definitionId: "common-pup",
        count: 2,
      },
    },
  ]),
  spell("epic-inferno", "Epic", 5, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "dealDamage",
        selector: { kind: "allMinions", side: "opponent" },
        amount: 3,
      },
    },
  ]),
  spell("epic-blessing", "Epic", 3, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "buff",
        selector: { kind: "chosen" },
        attack: 2,
        health: 2,
      },
    },
  ]),
  spell("epic-frostbolt", "Epic", 3, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "freeze", selector: { kind: "chosen" } },
    },
  ]),
  spell("legendary-meteor", "Legendary", 7, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 8 },
    },
  ]),
  spell("legendary-rebirth", "Legendary", 6, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "heal", selector: { kind: "heroSelf" }, amount: 10 },
    },
  ]),
  spell("mythic-apocalypse", "Mythic", 8, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "dealDamage",
        selector: { kind: "allMinions", side: "opponent" },
        amount: 6,
      },
    },
  ]),
];

const ARTIFACTS: CardDefinition[] = [
  artifact("common-buckler", "Common", 1, 2),
  artifact("common-warhorn", "Common", 2, 3, [
    {
      trigger: { kind: "aura" },
      effect: {
        kind: "buff",
        selector: { kind: "allMinions", side: "self" },
        attack: 1,
        health: 0,
      },
    },
  ]),
  artifact("rare-standard", "Rare", 3, 3, [
    {
      trigger: { kind: "aura" },
      effect: {
        kind: "buff",
        selector: { kind: "allMinions", side: "self" },
        attack: 0,
        health: 1,
      },
    },
  ]),
  artifact("rare-emblem", "Rare", 2, 2),
  artifact("epic-banner", "Epic", 4, 4, [
    {
      trigger: { kind: "aura" },
      effect: {
        kind: "buff",
        selector: { kind: "allMinions", side: "self" },
        attack: 1,
        health: 1,
      },
    },
  ]),
  artifact("epic-relic", "Epic", 4, 3),
  artifact("legendary-crown", "Legendary", 5, 5, [
    {
      trigger: { kind: "aura" },
      effect: {
        kind: "buff",
        selector: { kind: "allMinions", side: "self" },
        attack: 2,
        health: 1,
      },
    },
  ]),
  artifact("legendary-heirloom", "Legendary", 5, 4),
  artifact("mythic-worldstone", "Mythic", 6, 6, [
    {
      trigger: { kind: "aura" },
      effect: {
        kind: "buff",
        selector: { kind: "allMinions", side: "self" },
        attack: 2,
        health: 2,
      },
    },
  ]),
];

export const VANILLA_SET: CardDefinition[] = [
  ...CREATURES,
  ...SPELLS,
  ...ARTIFACTS,
];
