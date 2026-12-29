import type { CardDefinition, ContentRegistry } from "../../src/types/cards";
import type { CardEffectBinding } from "../../src/types/effects";

/**
 * A tiny in-memory ContentRegistry of vanilla creatures for tests to drive
 * `createMatch`/`applyCommand` through. None of these use `effects` (stage 1
 * doesn't evaluate them) — keyword-bearing cards exist so combat/turn rules
 * that key off `Keyword` can be exercised without a real content pipeline.
 */
function creature(
  id: string,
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
    rarity: "Common",
    metadata: { image: "", ticker: "$TEST" },
  };
}

function spell(
  id: string,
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
    rarity: "Common",
    metadata: { image: "", ticker: "$TEST" },
  };
}

function artifact(
  id: string,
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
    rarity: "Common",
    metadata: { image: "", ticker: "$TEST" },
  };
}

export const TEST_DEFINITIONS: CardDefinition[] = [
  // Symmetric vanillas, cost == attack == health, for generic mana/board tests.
  creature("vanilla-1-1", 1, 1, 1),
  creature("vanilla-2-2", 2, 2, 2),
  creature("vanilla-3-3", 3, 3, 3),
  creature("vanilla-4-4", 4, 4, 4),
  creature("vanilla-5-5", 5, 5, 5),

  // Cost-1 "matchup" cards with independently controlled attack/health, so
  // combat math scenarios can be built in a single turn without spending
  // several turns growing mana. Named `m-a<attack>-h<health>`.
  creature("m-a3-h5", 1, 3, 5),
  creature("m-a2-h4", 1, 2, 4),
  creature("m-a2-h3", 1, 2, 3),
  creature("m-a5-h10", 1, 5, 10),
  creature("m-a4-h5", 1, 4, 5),
  creature("m-a1-h3", 1, 1, 3),
  creature("m-a3-h2", 1, 3, 2),
  creature("m-a5-h3", 1, 5, 3),
  creature("m-a0-h5", 1, 0, 5),
  creature("m-a10-h5", 1, 10, 5),

  // Charge variants of the matchup cards above, for hero-attack tests that
  // want to attack the same turn without a full round of setup.
  creature("m-a5-h3-charge", 1, 5, 3, ["Charge"]),
  creature("m-a10-h5-charge", 1, 10, 5, ["Charge"]),
  creature("m-a2-h3-charge", 1, 2, 3, ["Charge"]),
  creature("m-a3-h3-charge", 1, 3, 3, ["Charge"]),

  // Zero-cost, for mana-edge tests.
  creature("zero-cost-1-1", 0, 1, 1),

  // Keyword cards.
  creature("taunt-2-3", 2, 2, 3, ["Taunt"]),
  creature("charge-3-3", 3, 3, 3, ["Charge"]),
  creature("divine-shield-2-5", 2, 2, 5, ["DivineShield"]),
  creature("divine-shield-2-2", 2, 2, 2, ["DivineShield"]),
  creature("windfury-3-3", 3, 3, 3, ["Windfury"]),
  creature("charge-windfury-4-4", 4, 4, 4, ["Charge", "Windfury"]),

  // Effect-less Spell — a deck may legally contain a card with no bindings
  // at all; it should still play cleanly (pay mana, straight to graveyard).
  {
    id: "test-spell-1",
    name: "test-spell-1",
    type: "Spell",
    manaCost: 1,
    keywords: [],
    effects: [],
    rarity: "Common",
    metadata: { image: "", ticker: "$TEST" },
  },

  // A minimal, cheap Creature used as a `summon` primitive's definitionId
  // target and as a plain playable vanilla for effects tests.
  creature("token-1-1", 1, 1, 1),

  // --- Spells --------------------------------------------------------
  spell("spell-draw-2-self", 1, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "draw", side: "self", amount: 2 },
    },
  ]),
  spell("spell-deal-3-chosen", 2, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 3 },
    },
  ]),
  spell("spell-heal-4-chosen", 2, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "heal", selector: { kind: "chosen" }, amount: 4 },
    },
  ]),
  spell("spell-freeze-chosen", 3, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "freeze", selector: { kind: "chosen" } },
    },
  ]),
  spell("spell-buff-chosen", 3, [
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
  spell("spell-destroy-chosen", 3, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "destroy", selector: { kind: "chosen" } },
    },
  ]),
  spell("spell-silence-chosen", 2, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "silence", selector: { kind: "chosen" } },
    },
  ]),
  spell("spell-grant-taunt-chosen", 2, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "grantKeyword",
        selector: { kind: "chosen" },
        keyword: "Taunt",
      },
    },
  ]),
  spell("spell-damage-and-freeze-chosen", 3, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "sequence",
        effects: [
          { kind: "dealDamage", selector: { kind: "chosen" }, amount: 2 },
          { kind: "freeze", selector: { kind: "chosen" } },
        ],
      },
    },
  ]),
  spell("spell-freeze-and-draw-chosen", 3, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "sequence",
        effects: [
          { kind: "freeze", selector: { kind: "chosen" } },
          { kind: "draw", side: "self", amount: 1 },
        ],
      },
    },
  ]),
  spell("spell-aoe-1-enemy-board", 2, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "dealDamage",
        selector: { kind: "allMinions", side: "opponent" },
        amount: 1,
      },
    },
  ]),
  spell("spell-random-3-enemy", 1, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "dealDamage",
        selector: { kind: "randomEnemyMinion" },
        amount: 3,
      },
    },
  ]),
  spell("spell-summon-token-self", 2, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "summon",
        side: "self",
        definitionId: "token-1-1",
        count: 1,
      },
    },
  ]),

  // --- Artifacts -------------------------------------------------------
  // Plain: no aura, exists purely to exercise slot occupancy/replacement
  // and durability-driven destruction.
  artifact("artifact-plain-2dur", 2, 2),
  // Anthem: while equipped, all of the controller's minions (itself isn't a
  // minion, so this only ever reaches the board) get +1/+1.
  artifact("artifact-anthem-plus1-plus1", 3, 3, [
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
  // Aura variant matching the reviewer's PlayCard-death-sweep repro: +0/+2
  // to all of the controller's minions while equipped — an Artifact
  // counterpart to the "aura-plus0-plus2-self" Creature above, needed so a
  // test can replace it with a plain Artifact (`artifact-plain-2dur`) and
  // observe whether the eviction correctly sweeps a minion that's only
  // alive because of this aura.
  artifact("artifact-aura-plus0-plus2", 2, 2, [
    {
      trigger: { kind: "aura" },
      effect: {
        kind: "buff",
        selector: { kind: "allMinions", side: "self" },
        attack: 0,
        health: 2,
      },
    },
  ]),

  // --- Creatures with battlecry ----------------------------------------
  creature(
    "battlecry-deal-2-chosen",
    2,
    2,
    2,
    [],
    [
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 2 },
      },
    ],
  ),
  creature(
    "battlecry-buff-chosen",
    3,
    2,
    2,
    [],
    [
      {
        trigger: { kind: "battlecry" },
        effect: {
          kind: "buff",
          selector: { kind: "chosen" },
          attack: 2,
          health: 2,
        },
      },
    ],
  ),
  creature(
    "battlecry-freeze-chosen",
    3,
    2,
    2,
    [],
    [
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "freeze", selector: { kind: "chosen" } },
      },
    ],
  ),
  creature(
    "battlecry-grant-taunt-self",
    2,
    1,
    4,
    [],
    [
      {
        trigger: { kind: "battlecry" },
        effect: {
          kind: "grantKeyword",
          selector: { kind: "self" },
          keyword: "Taunt",
        },
      },
    ],
  ),
  creature(
    "battlecry-summon-token",
    3,
    2,
    2,
    [],
    [
      {
        trigger: { kind: "battlecry" },
        effect: {
          kind: "summon",
          side: "self",
          definitionId: "token-1-1",
          count: 1,
        },
      },
    ],
  ),

  // --- Creatures with deathrattle ----------------------------------------
  creature(
    "deathrattle-3-random-enemy",
    2,
    2,
    2,
    [],
    [
      {
        trigger: { kind: "deathrattle" },
        effect: {
          kind: "dealDamage",
          selector: { kind: "randomEnemyMinion" },
          amount: 3,
        },
      },
    ],
  ),
  creature(
    "deathrattle-2-opponent-hero",
    2,
    2,
    1,
    [],
    [
      {
        trigger: { kind: "deathrattle" },
        effect: {
          kind: "dealDamage",
          selector: { kind: "heroOpponent" },
          amount: 2,
        },
      },
    ],
  ),
  creature(
    "deathrattle-summon-token",
    2,
    2,
    1,
    [],
    [
      {
        trigger: { kind: "deathrattle" },
        effect: {
          kind: "summon",
          side: "self",
          definitionId: "token-1-1",
          count: 1,
        },
      },
    ],
  ),

  // --- Creatures with an aura --------------------------------------------
  // +0/+2 to all of the controller's minions (including itself) while alive.
  creature(
    "aura-plus0-plus2-self",
    2,
    1,
    1,
    [],
    [
      {
        trigger: { kind: "aura" },
        effect: {
          kind: "buff",
          selector: { kind: "allMinions", side: "self" },
          attack: 0,
          health: 2,
        },
      },
    ],
  ),

  // --- Creatures with turnStart/turnEnd bindings --------------------------
  creature(
    "turnstart-heal-1-self-hero",
    2,
    2,
    2,
    [],
    [
      {
        trigger: { kind: "turnStart", side: "self" },
        effect: { kind: "heal", selector: { kind: "heroSelf" }, amount: 1 },
      },
    ],
  ),
  creature(
    "turnend-deal-1-opponent-hero",
    2,
    2,
    2,
    [],
    [
      {
        trigger: { kind: "turnEnd", side: "self" },
        effect: {
          kind: "dealDamage",
          selector: { kind: "heroOpponent" },
          amount: 1,
        },
      },
    ],
  ),
];

export function createTestRegistry(
  definitions: CardDefinition[] = TEST_DEFINITIONS,
): ContentRegistry {
  const byId = new Map(definitions.map((d) => [d.id, d]));
  return {
    get: (id) => byId.get(id),
    has: (id) => byId.has(id),
  };
}

/** A legal deck (default: ruleset deckSize) of a single definition,
 * repeated. Good whenever a test doesn't care about deck composition, or
 * specifically wants every card in a player's hand to be the same
 * definition (sidesteps needing to predict shuffle order). */
export function repeatedDeck(definitionId: string, size = 30): string[] {
  return Array.from({ length: size }, () => definitionId);
}

/** A legal deck built by cycling through several definitions, so
 * hands/draws aren't all-identical. */
export function cycledDeck(definitionIds: string[], size = 30): string[] {
  return Array.from(
    { length: size },
    (_, i) => definitionIds[i % definitionIds.length]!,
  );
}
