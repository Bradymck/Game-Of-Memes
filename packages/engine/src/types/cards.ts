import type { CardEffectBinding } from "./effects";

/** What a card fundamentally is. Spell/Artifact types are defined here for
 * shape completeness but are not playable yet — stage 1 only implements
 * Creature via PlayCard. */
export type CardType = "Creature" | "Spell" | "Artifact";

export type Rarity = "Common" | "Rare" | "Epic" | "Legendary" | "Mythic";

/** The full stage-1 keyword vocabulary. Rush/Lifesteal/Poisonous/Stealth are
 * deferred to v1.1 per the plan and intentionally absent. */
export type Keyword = "Taunt" | "Charge" | "DivineShield" | "Windfury";

/**
 * Runtime mirror of `Keyword`, additive per the same reasoning as
 * `types/effects.ts`'s `EFFECT_KINDS`/`TRIGGER_KINDS`/`SELECTOR_KINDS` —
 * lets `packages/content`'s `verifyContent.ts` validate a generated
 * definition's `keywords` array against this package's real vocabulary
 * instead of trusting the zod schema's own (separately, already-checked)
 * mirror alone. `AssertExactMembers` below is the same one-tuple
 * mutual-extends compile-time check `types/effects.ts` uses.
 */
type AssertExactMembers<Union extends string, Arr extends readonly Union[]> = [
  Union,
] extends [Arr[number]]
  ? true
  : false;

export const KEYWORDS = [
  "Taunt",
  "Charge",
  "DivineShield",
  "Windfury",
] as const satisfies readonly Keyword[];
const _keywordsComplete: AssertExactMembers<Keyword, typeof KEYWORDS> = true;

/**
 * A card design (immutable per content version). Distinct from a
 * `CardInstance`, which is a specific copy of a design living in a match.
 */
export interface CardDefinition {
  id: string;
  name: string;
  type: CardType;
  manaCost: number;
  /** Creature attack. Undefined for Spell/Artifact. */
  attack?: number;
  /** Creature health. Undefined for Spell/Artifact. */
  health?: number;
  /** Artifact durability. Undefined for Creature/Spell. */
  durability?: number;
  keywords: Keyword[];
  effects: CardEffectBinding[];
  rarity: Rarity;
  metadata: {
    image: string;
    ticker: string;
  };
}

/** Read-only lookup the engine is given at match-creation and command time.
 * Stage 1 never mutates or iterates the registry — it only looks up single
 * definitions by id. */
export interface ContentRegistry {
  get(definitionId: string): CardDefinition | undefined;
  has(definitionId: string): boolean;
}

/** Everything the engine needs from the outside world to run a match. The
 * only external dependency `packages/engine` has — content is data, not a
 * platform API. */
export interface EngineContext {
  content: ContentRegistry;
}
