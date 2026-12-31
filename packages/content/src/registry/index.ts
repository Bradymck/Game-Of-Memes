import basedKids from "./collections/based-kids.json";
import mythicY2kgames from "./collections/mythic-y2kgames.json";
import unalikeFaces from "./collections/unalike-faces.json";
import vibeMostWanted from "./collections/vibe-most-wanted.json";
import theCartel from "./collections/the-cartel.json";
import jbmOhioCity from "./collections/jbm-ohio-city.json";
import rottenRiches from "./collections/rotten-riches.json";
import {
  CollectionRegistryEntrySchema,
  type CollectionRegistryEntry,
} from "./schema";

/**
 * The 7 known VibeMarket collection contracts, seeded from
 * `apps/web/lib/vibemarket-contracts.ts` (same 7 addresses) and reviewed
 * per the plan's "Collection registry" section. Each entry is a checked-in
 * JSON file under `registry/collections/` (see each file's own `notes`
 * for how its `policy`/`richTraitKeys` were determined) — this module's
 * only job is to load, validate, and index them.
 *
 * Every entry is re-validated through `CollectionRegistryEntrySchema` at
 * import time (not just trusted as already-correct JSON) so a hand-edited
 * registry file that drifts from the schema fails immediately and loudly,
 * the same "fail loudly, never publish a bad shape" posture
 * `schema.ts`'s `parseCardDefinition` takes for generated content.
 */
const RAW_ENTRIES: unknown[] = [
  basedKids,
  mythicY2kgames,
  unalikeFaces,
  vibeMostWanted,
  theCartel,
  jbmOhioCity,
  rottenRiches,
];

function normalizeTraitMappingRule<
  T extends { traitKey: string; traitValue: string },
>(rule: T): T {
  return {
    ...rule,
    traitKey: rule.traitKey.toLowerCase().trim(),
    traitValue: rule.traitValue.toLowerCase().trim(),
  };
}

/**
 * Parses + normalizes every registry file once at module load. Rule
 * `traitKey`/`traitValue` are lowercased/trimmed here so a registry author
 * can write `"Game"` in the JSON and have it match
 * `classifier/normalize.ts`'s already-lowercased custom attribute keys
 * without every author having to remember to hand-lowercase — see
 * `registry/schema.ts`'s `TraitMappingRuleSchema` doc comment.
 */
function loadRegistry(): CollectionRegistryEntry[] {
  const seen = new Set<string>();
  const seenContracts = new Set<string>();
  return RAW_ENTRIES.map((raw) => {
    const entry = CollectionRegistryEntrySchema.parse(raw);
    if (seen.has(entry.collectionSlug)) {
      throw new Error(
        `registry/index.ts: duplicate collectionSlug "${entry.collectionSlug}"`,
      );
    }
    seen.add(entry.collectionSlug);
    const normalizedAddress = entry.contractAddress.toLowerCase();
    if (seenContracts.has(normalizedAddress)) {
      throw new Error(
        `registry/index.ts: duplicate contractAddress "${entry.contractAddress}"`,
      );
    }
    seenContracts.add(normalizedAddress);
    return {
      ...entry,
      richTraitKeys: entry.richTraitKeys.map((key) => key.toLowerCase().trim()),
      traitMappingRules: entry.traitMappingRules.map(normalizeTraitMappingRule),
    };
  });
}

export const COLLECTION_REGISTRY: readonly CollectionRegistryEntry[] =
  Object.freeze(loadRegistry());

const BY_SLUG = new Map(
  COLLECTION_REGISTRY.map((entry) => [entry.collectionSlug, entry]),
);
const BY_CONTRACT_ADDRESS = new Map(
  COLLECTION_REGISTRY.map((entry) => [
    entry.contractAddress.toLowerCase(),
    entry,
  ]),
);

export function getCollectionEntry(
  collectionSlug: string,
): CollectionRegistryEntry | undefined {
  return BY_SLUG.get(collectionSlug);
}

export function getCollectionEntryByContractAddress(
  contractAddress: string,
): CollectionRegistryEntry | undefined {
  return BY_CONTRACT_ADDRESS.get(contractAddress.toLowerCase());
}

export function listCollectionSlugs(): string[] {
  return COLLECTION_REGISTRY.map((entry) => entry.collectionSlug);
}

export {
  CollectionRegistryEntrySchema,
  RegistryPolicySchema,
  TraitMappingRuleSchema,
  parseCollectionRegistryEntry,
} from "./schema";
export type {
  CollectionRegistryEntry,
  RegistryPolicy,
  TraitMappingRule,
} from "./schema";
export { resolveEffectivePolicy, isClassifiable } from "./policy";
export type { InterfaceDetection } from "./policy";
export { SYNTHETIC_TOKENS, syntheticTokenIds } from "./tokens";
export {
  getDesignOverride,
  DesignOverrideEntrySchema,
  DesignOverrideTableSchema,
  parseDesignOverrideTable,
} from "./designs/index";
export type { DesignOverrideEntry, DesignOverrideTable } from "./designs/index";
export {
  EXCLUDED_DESIGNS,
  EXCLUDED_NAME_TRAIT_HASHES,
  isExcludedDesign,
  isExcludedDesignId,
  isExcludedByNameTrait,
} from "./exclusions";
export type { ExcludedDesign } from "./exclusions";
