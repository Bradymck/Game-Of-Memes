import type { CardType, Rarity } from "@gom/engine";

export interface BaseStats {
  manaCost: number;
  /** Creature only. */
  attack?: number;
  /** Creature only. */
  health?: number;
  /** Artifact only. Added in stage 2a (`classifier/classify.ts`) — the
   * plan's original table only specified Artifact `manaCost`, which left
   * every classified Artifact with an undefined `durability` and
   * `@gom/engine`'s own `def.durability ?? 1` default (`engine.ts`,
   * `rules/turn.ts`'s per-turn decrement): a `durability`-less artifact
   * dies at the end of its very first turn on the board. Values below are
   * this package's own reviewed table, kept in the same ballpark as
   * `starter.ts`'s hand-authored artifact durabilities (2-6). */
  durability?: number;
}

/**
 * Rarity-only base stats, per the plan's classifier "Base stats by rarity"
 * table (docs/TDD.md / the original plan's "Content layer" section, step
 * 4): Creature cost/atk/hp Common 2/2/2, Rare 3/3/3, Epic 5/4/5, Legendary
 * 7/6/7, Mythic 9/8/8; Spell cost 1/2/4/6/8; Artifact cost 2/3/5/7/9.
 *
 * Used starting Phase 3 (ahead of the full Phase 2 classifier) by
 * `apps/web/app/api/cards/route.ts` to replace market-cap-derived stats
 * for the legacy Creature-only read path — see that route's own comment
 * on why waiting for Phase 2 wasn't acceptable (mythics were coming out
 * 1/1/1). Spell/Artifact entries are included now, even though nothing
 * calls them yet, because the full classifier needs exactly this table
 * for those types too — one rarity-stats table, not two written a phase
 * apart.
 */
const CREATURE_STATS_BY_RARITY: Record<
  Rarity,
  { manaCost: number; attack: number; health: number }
> = {
  Common: { manaCost: 2, attack: 2, health: 2 },
  Rare: { manaCost: 3, attack: 3, health: 3 },
  Epic: { manaCost: 5, attack: 4, health: 5 },
  Legendary: { manaCost: 7, attack: 6, health: 7 },
  Mythic: { manaCost: 9, attack: 8, health: 8 },
};

const SPELL_MANA_COST_BY_RARITY: Record<Rarity, number> = {
  Common: 1,
  Rare: 2,
  Epic: 4,
  Legendary: 6,
  Mythic: 8,
};

const ARTIFACT_MANA_COST_BY_RARITY: Record<Rarity, number> = {
  Common: 2,
  Rare: 3,
  Epic: 5,
  Legendary: 7,
  Mythic: 9,
};

const ARTIFACT_DURABILITY_BY_RARITY: Record<Rarity, number> = {
  Common: 2,
  Rare: 3,
  Epic: 4,
  Legendary: 5,
  Mythic: 6,
};

export function baseStatsForRarity(type: CardType, rarity: Rarity): BaseStats {
  switch (type) {
    case "Creature":
      return CREATURE_STATS_BY_RARITY[rarity];
    case "Spell":
      return { manaCost: SPELL_MANA_COST_BY_RARITY[rarity] };
    case "Artifact":
      return {
        manaCost: ARTIFACT_MANA_COST_BY_RARITY[rarity],
        durability: ARTIFACT_DURABILITY_BY_RARITY[rarity],
      };
    default: {
      const exhaustive: never = type;
      throw new Error(`baseStatsForRarity: unknown card type "${exhaustive}"`);
    }
  }
}

/** The on-chain `getTokenRarity()` result is a 1-5 uint8 — this is the ONE
 * place that number gets turned into the engine's 5-tier `Rarity` enum, so
 * every caller (today just the legacy `/api/cards` adapter path; later the
 * full classifier) shares the same mapping. `0` (unopened) and anything
 * outside 1-5 have no legal mapping — callers must not have reached here
 * with one; asserted via a throw rather than a silent "Common" fallback,
 * since a wrong rarity used to be exactly this bug's root cause. */
const RARITY_BY_ON_CHAIN_VALUE: Record<number, Rarity> = {
  1: "Common",
  2: "Rare",
  3: "Epic",
  4: "Legendary",
  5: "Mythic",
};

export function rarityFromOnChainValue(value: number): Rarity {
  const rarity = RARITY_BY_ON_CHAIN_VALUE[value];
  if (!rarity) {
    throw new Error(
      `rarityFromOnChainValue: no Rarity mapping for on-chain value ${value} (expected 1-5)`,
    );
  }
  return rarity;
}
