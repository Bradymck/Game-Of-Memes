export {
  RaritySchema,
  KeywordSchema,
  CardTypeSchema,
  TargetSelectorSchema,
  TriggerSchema,
  EffectPrimitiveSchema,
  CardEffectBindingSchema,
  CardDefinitionSchema,
  CardInstanceSchema,
  parseCardDefinition,
  parseCardInstance,
} from "./schema";
export type { CardInstance } from "./schema";

export { createRegistry } from "./registry";

export { STARTER_SET } from "./starter";

export { adaptLegacyCards, legacyDefinitionId } from "./adapters/legacyCards";
export type {
  LegacyCard,
  AdaptLegacyCardsResult,
} from "./adapters/legacyCards";

export { validateDeck, isGenericDefinitionId } from "./validateDeck";
export type {
  DeckError,
  DeckErrorCode,
  ValidateDeckResult,
} from "./validateDeck";

export { baseStatsForRarity, rarityFromOnChainValue } from "./baseStats";
export type { BaseStats } from "./baseStats";
