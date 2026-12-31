import type { CardDefinition, CardType, Keyword, Rarity } from "@gom/engine";

/**
 * Derives deck-builder filter facets from a set of definitions — per this
 * stage's instruction "facets.ts deriving filter facets (type, cost,
 * collection, rarity, keyword)". Pure and stage-2b-agnostic: this module
 * only computes WHAT the available filter values are and how many
 * definitions match each; the deck builder UI itself is stage 2b's job.
 *
 * "Collection" is derived from `definition.id`'s own
 * `"<collectionSlug>/..."` shape (`legacy/`- and `synthetic/`-prefixed
 * ids, and `starter.ts`'s bare ids with no slash, all fall back to a
 * fixed pseudo-collection label below rather than a slash-split
 * fragment) — no dependency on the registry needed just to bucket
 * definitions by where they came from.
 */

export const LEGACY_COLLECTION_LABEL = "legacy";
export const SYNTHETIC_COLLECTION_LABEL = "synthetic";
export const STARTER_COLLECTION_LABEL = "starter";

export function collectionLabelForDefinition(
  definition: CardDefinition,
): string {
  const slashIndex = definition.id.indexOf("/");
  if (slashIndex === -1) return STARTER_COLLECTION_LABEL;
  const prefix = definition.id.slice(0, slashIndex);
  if (prefix === "legacy") return LEGACY_COLLECTION_LABEL;
  if (prefix === "synthetic") return SYNTHETIC_COLLECTION_LABEL;
  return prefix;
}

export interface FacetCount<T> {
  value: T;
  count: number;
}

export interface DeckFacets {
  types: FacetCount<CardType>[];
  costs: FacetCount<number>[];
  collections: FacetCount<string>[];
  rarities: FacetCount<Rarity>[];
  keywords: FacetCount<Keyword>[];
}

function tally<T>(values: Iterable<T>): FacetCount<T>[] {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].map(([value, count]) => ({ value, count }));
}

function sortFacets<T>(
  facets: FacetCount<T>[],
  compare: (a: T, b: T) => number,
): FacetCount<T>[] {
  return [...facets].sort((a, b) => compare(a.value, b.value));
}

const RARITY_ORDER: Rarity[] = [
  "Common",
  "Rare",
  "Epic",
  "Legendary",
  "Mythic",
];

/**
 * Builds every facet's value list + count from `definitions` (typically a
 * wallet's resolved definitions plus `STARTER_SET`). Deterministic
 * ordering (never Set/Map iteration order left to chance): types and
 * collections alphabetically, costs ascending, rarities in game order,
 * keywords alphabetically — so a deck builder's filter chips render in a
 * stable order across reloads without doing their own sort.
 */
export function deriveDeckFacets(
  definitions: readonly CardDefinition[],
): DeckFacets {
  const types = sortFacets(tally(definitions.map((d) => d.type)), (a, b) =>
    a.localeCompare(b),
  );
  const costs = sortFacets(
    tally(definitions.map((d) => d.manaCost)),
    (a, b) => a - b,
  );
  const collections = sortFacets(
    tally(definitions.map(collectionLabelForDefinition)),
    (a, b) => a.localeCompare(b),
  );
  const rarities = sortFacets(
    tally(definitions.map((d) => d.rarity)),
    (a, b) => RARITY_ORDER.indexOf(a) - RARITY_ORDER.indexOf(b),
  );
  const keywords = sortFacets(
    tally(definitions.flatMap((d) => d.keywords)),
    (a, b) => a.localeCompare(b),
  );

  return { types, costs, collections, rarities, keywords };
}
