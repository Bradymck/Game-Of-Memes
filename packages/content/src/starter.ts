import type { CardDefinition, CardEffectBinding } from "@gom/engine";
import { PLACEHOLDER_CARD_IMAGE as PLACEHOLDER_IMAGE } from "./constants";

/**
 * The provisional free starter set: ~40 vanilla-ish definitions across all
 * three card types and all five rarities (Taunt included at low rarity),
 * available to every wallet so a player with zero or sparse NFTs can still
 * build a legal 30-card deck and play solo/unranked — per the plan's
 * "Synthetic cards" section.
 *
 * This is a RELOCATION, not a rewrite: these 41 definitions used to live
 * directly in `packages/ai/sim/fixtures/vanillaSet.ts` (content owns card
 * data, per the plan's layering rule — `packages/ai/sim/fixtures/
 * vanillaSet.ts` now re-exports `STARTER_SET` from here as `VANILLA_SET`
 * so its sim/tests keep working unchanged). Two differences from the
 * original fixture, both required by this stage:
 *   - `metadata.image` points at `apps/web/public/placeholder.svg` (an
 *     existing generic placeholder asset) instead of the empty string the
 *     AI-only fixture used, since these definitions are now rendered by a
 *     real client.
 *   - Every definition gets a human-readable `name` distinct from its
 *     `id`, instead of reusing the id as the name.
 */

const STARTER_TICKER = "$STARTER";

function creature(
  id: string,
  name: string,
  rarity: CardDefinition["rarity"],
  manaCost: number,
  attack: number,
  health: number,
  keywords: CardDefinition["keywords"] = [],
  effects: CardEffectBinding[] = [],
): CardDefinition {
  return {
    id,
    name,
    type: "Creature",
    manaCost,
    attack,
    health,
    keywords,
    effects,
    rarity,
    metadata: { image: PLACEHOLDER_IMAGE, ticker: STARTER_TICKER },
  };
}

function spell(
  id: string,
  name: string,
  rarity: CardDefinition["rarity"],
  manaCost: number,
  effects: CardEffectBinding[] = [],
): CardDefinition {
  return {
    id,
    name,
    type: "Spell",
    manaCost,
    keywords: [],
    effects,
    rarity,
    metadata: { image: PLACEHOLDER_IMAGE, ticker: STARTER_TICKER },
  };
}

function artifact(
  id: string,
  name: string,
  rarity: CardDefinition["rarity"],
  manaCost: number,
  durability: number,
  effects: CardEffectBinding[] = [],
): CardDefinition {
  return {
    id,
    name,
    type: "Artifact",
    manaCost,
    durability,
    keywords: [],
    effects,
    rarity,
    metadata: { image: PLACEHOLDER_IMAGE, ticker: STARTER_TICKER },
  };
}

const CREATURES: CardDefinition[] = [
  // --- Common (4) ----------------------------------------------------------
  creature("common-pup", "Pocket Pup", "Common", 1, 1, 1),
  creature("common-slime", "Gutter Slime", "Common", 2, 2, 2),
  creature("common-guard", "Rookie Guard", "Common", 2, 1, 3, ["Taunt"]),
  creature("common-scout", "Meme Scout", "Common", 1, 2, 1, ["Charge"]),

  // --- Rare (5) --------------------------------------------------------------
  creature("rare-brawler", "Back-Alley Brawler", "Rare", 3, 4, 3),
  creature("rare-sentinel", "Vigilant Sentinel", "Rare", 3, 2, 5, ["Taunt"]),
  creature("rare-raider", "Shitpost Raider", "Rare", 3, 4, 2, ["Charge"]),
  creature("rare-templar", "Diamond Templar", "Rare", 3, 3, 4, [
    "DivineShield",
  ]),
  creature(
    "rare-shaman",
    "Rug Shaman",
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

  // --- Epic (4) --------------------------------------------------------------
  creature("epic-golem", "Concrete Golem", "Epic", 5, 5, 6),
  creature("epic-warden", "Vault Warden", "Epic", 5, 3, 8, ["Taunt"]),
  creature("epic-berserker", "Degenerate Berserker", "Epic", 5, 6, 4, [
    "Charge",
  ]),
  creature("epic-paladin", "Diamond-Handed Paladin", "Epic", 5, 4, 6, [
    "DivineShield",
  ]),

  // --- Legendary (4) -----------------------------------------------------
  creature("legendary-titan", "Market Titan", "Legendary", 7, 7, 8),
  creature("legendary-colossus", "Chart Colossus", "Legendary", 7, 6, 9, [
    "Taunt",
  ]),
  creature(
    "legendary-phoenix",
    "Rugpull Phoenix",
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
    "Emberwing Whale",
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
  creature("mythic-worldeater", "World-Eating Whale", "Mythic", 9, 9, 9, [
    "Windfury",
  ]),
  creature("mythic-overlord", "Meme Overlord", "Mythic", 9, 8, 9, [
    "Taunt",
    "DivineShield",
  ]),
  creature(
    "mythic-archivist",
    "Chain Archivist",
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
  spell("common-spark", "Static Spark", "Common", 1, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 2 },
    },
  ]),
  spell("common-mend", "Quick Mend", "Common", 1, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "heal", selector: { kind: "chosen" }, amount: 3 },
    },
  ]),
  spell("common-quickdraw", "Quickdraw", "Common", 1, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "draw", side: "self", amount: 1 },
    },
  ]),
  spell("rare-fireball", "Fireball", "Rare", 4, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 5 },
    },
  ]),
  spell("rare-renew", "Renewal", "Rare", 3, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "heal", selector: { kind: "chosen" }, amount: 6 },
    },
  ]),
  spell("rare-reinforcements", "Reinforcements", "Rare", 2, [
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
  spell("epic-inferno", "Inferno Blast", "Epic", 5, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "dealDamage",
        selector: { kind: "allMinions", side: "opponent" },
        amount: 3,
      },
    },
  ]),
  spell("epic-blessing", "Blessing of Gains", "Epic", 3, [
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
  spell("epic-frostbolt", "Frostbolt", "Epic", 3, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "freeze", selector: { kind: "chosen" } },
    },
  ]),
  spell("legendary-meteor", "Meteor Strike", "Legendary", 7, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 8 },
    },
  ]),
  spell("legendary-rebirth", "Rebirth", "Legendary", 6, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "heal", selector: { kind: "heroSelf" }, amount: 10 },
    },
  ]),
  spell("mythic-apocalypse", "Apocalypse", "Mythic", 8, [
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
  artifact("common-buckler", "Wooden Buckler", "Common", 1, 2),
  artifact("common-warhorn", "Rally Warhorn", "Common", 2, 3, [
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
  artifact("rare-standard", "Battle Standard", "Rare", 3, 3, [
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
  artifact("rare-emblem", "Guild Emblem", "Rare", 2, 2),
  artifact("epic-banner", "War Banner", "Epic", 4, 4, [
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
  artifact("epic-relic", "Ancient Relic", "Epic", 4, 3),
  artifact("legendary-crown", "Crown of Command", "Legendary", 5, 5, [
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
  artifact("legendary-heirloom", "Family Heirloom", "Legendary", 5, 4),
  artifact("mythic-worldstone", "Worldstone Shard", "Mythic", 6, 6, [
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

export const STARTER_SET: CardDefinition[] = [
  ...CREATURES,
  ...SPELLS,
  ...ARTIFACTS,
];
