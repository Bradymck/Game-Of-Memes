import type { CardDefinition, ContentRegistry } from "../../src/types/cards";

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
): CardDefinition {
  return {
    id,
    name: id,
    type: "Creature",
    manaCost,
    attack,
    health,
    keywords,
    effects: [],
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

  // Non-Creature, for UNSUPPORTED_CARD_TYPE tests. Stage 1 never plays
  // these, but a deck may legally contain them.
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
