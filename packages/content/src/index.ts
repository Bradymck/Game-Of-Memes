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

// --- Stage 2a: collection registry -----------------------------------
// NOTE: imported via the explicit "./registry/index" path, never the bare
// "./registry" specifier above (which resolves to the PRE-EXISTING
// `registry.ts` file — `createRegistry`, the engine `ContentRegistry`
// builder — since a file takes precedence over a same-named sibling
// directory in every resolver this monorepo uses). Keeping this deep and
// explicit avoids that collision ever mattering, rather than relying on
// file-over-directory precedence being consistent everywhere.
export {
  COLLECTION_REGISTRY,
  getCollectionEntry,
  getCollectionEntryByContractAddress,
  listCollectionSlugs,
  CollectionRegistryEntrySchema,
  RegistryPolicySchema,
  TraitMappingRuleSchema,
  parseCollectionRegistryEntry,
  resolveEffectivePolicy,
  isClassifiable,
  SYNTHETIC_TOKENS,
  syntheticTokenIds,
  getDesignOverride,
  DesignOverrideEntrySchema,
  DesignOverrideTableSchema,
  parseDesignOverrideTable,
} from "./registry/index";
export type {
  CollectionRegistryEntry,
  RegistryPolicy,
  TraitMappingRule,
  InterfaceDetection,
  DesignOverrideEntry,
  DesignOverrideTable,
} from "./registry/index";

// --- Stage 2a: classifier ---------------------------------------------
export {
  classify,
  normalizeAttributes,
  sanitizeTraitString,
  designKey,
  isRichDesign,
  fnv1a32,
  toHex32,
  stableChecksum,
  hashRoll,
  hashPick,
  pickBaselineKeyword,
  pickGenericEffects,
  EFFECT_BANK_VERSION,
  applyLexicon,
} from "./classifier/index";
export type {
  ClassifyOptions,
  NormalizedAttributes,
  RawAttribute,
  LexiconMatch,
} from "./classifier/index";

// --- Stage 2a: instances + chain ownership resolution ------------------
export { resolveInstance } from "./instances/index";
export type {
  RawTokenMetadata,
  ResolveInstanceInput,
  ResolveInstanceResult,
  ResolveInstanceFailure,
  ResolveInstanceFailureCode,
  PendingReason,
} from "./instances/index";

export {
  ipfsToHttp,
  ipfsGatewayCandidates,
  fetchIpfsJson,
  IPFS_GATEWAYS,
  resolveOwnedInstances,
  PACK_ABI,
} from "./chain/index";
export type {
  WieldOwnedItem,
  WieldOwnerPage,
  WieldOwnerFetch,
  ChainReader,
  MetadataFetch,
  FetchIpfsJsonOptions,
  ResolveOwnedInstancesInput,
  ResolveOwnedInstancesResult,
  DroppedOwnedItem,
} from "./chain/index";

// --- Stage 2a: manifest (published-content lookup) ----------------------
export {
  ContentManifestSchema,
  CollectionJoinIndexSchema,
  JoinIndexRangeEntrySchema,
  parseContentManifest,
  manifestToPublishedDesignLookup,
  findRangeMatch,
  EMPTY_PUBLISHED_DESIGN_LOOKUP,
} from "./manifest";
export type {
  ContentManifest,
  ManifestDesignEntry,
  CollectionManifestEntry,
  CollectionJoinIndex,
  JoinIndexRangeEntry,
  PublishedDesignLookup,
} from "./manifest";

// --- Stage 2a: deck format + facets -------------------------------------
export {
  UNRESTRICTED_FORMAT,
  isStarterDefinitionId,
  validateDeckAgainstFormat,
  fillWithStarterCards,
  deriveDeckFacets,
  collectionLabelForDefinition,
  LEGACY_COLLECTION_LABEL,
  SYNTHETIC_COLLECTION_LABEL,
  STARTER_COLLECTION_LABEL,
} from "./deck/index";
export type {
  DeckFormat,
  FormatDeckError,
  FormatValidationResult,
  ValidateDeckAgainstFormatOptions,
  DeckFacets,
  FacetCount,
} from "./deck/index";

// --- Stage 2a: content pipeline (pure core; CLI scripts live in
// top-level pipeline/, outside this package's typecheck) ----------------
export {
  buildContent,
  diffContent,
  verifyContent,
  stableStringify,
  buildCollectionJoinIndex,
  parseTokenSampleFile,
  TokenSampleFileSchema,
  TokenSampleSchema,
  verifyRoundTrip,
  KNOWN_ABSENT_TOKEN_SAMPLES,
} from "./pipeline/index";
export type {
  BuildContentInput,
  BuildContentResult,
  DiffResult,
  DiffEntry,
  VerifyResult,
  VerifyIssue,
  VerifyContentInput,
  RawSnapshot,
  RawDesignSample,
  RawTrait,
  RawTokenRange,
  SampleDefinitionPair,
  TokenSample,
  TokenSampleFile,
  RoundTripIssue,
  RoundTripResult,
  KnownAbsentEntry,
  VerifyRoundTripInput,
} from "./pipeline/index";
export {
  RawSnapshotSchema,
  RawDesignSampleSchema,
  RawTraitSchema,
  RawTokenRangeSchema,
  parseRawSnapshot,
} from "./pipeline/index";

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

// --- Stage 2b: published-content loader (one static-import read path for
// both apps/web and apps/match) -----------------------------------------
export { loadPublishedContent } from "./publishedContent";
export type { PublishedContent } from "./publishedContent";
