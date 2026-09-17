import type {
  CardDefinition,
  CardEffectBinding,
  CardType,
  Keyword,
  Rarity,
} from "@gom/engine";
import type { CollectionRegistryEntry } from "../registry/schema";
import { PLACEHOLDER_CARD_IMAGE } from "../constants";
import type { NormalizedAttributes } from "./normalize";
import { designKey, isRichDesign } from "./designKey";
import { hashRoll } from "./hash";
import { pickBaselineKeyword } from "./keywordPool";
import { pickGenericEffects } from "./effectBank";
import { applyLexicon } from "./lexicon";
import { baseStatsForRarity } from "../baseStats";

/**
 * The full classifier, steps 2-8 of the plan's "Content layer" section
 * (step 1, normalization, is `normalize.ts`'s job and already done by the
 * time a caller has a `NormalizedAttributes` to hand in here).
 *
 * Pure: no I/O, no clock, no tokenId — the SAME `(normalized,
 * registryEntry)` pair always produces the SAME `CardDefinition`, which is
 * exactly what lets `pipeline/build.ts` be a deterministic, re-runnable
 * function of its raw inputs.
 *
 * `opts.displayName`/`opts.image` let a caller with real per-design sample
 * data (the pipeline, grouping raw tokens by design key) hand in a
 * representative name/image; both are OPTIONAL and this function still
 * produces a fully valid `CardDefinition` without them (a generic
 * "<collection> (<rarity>)" name and the shared placeholder image) — the
 * literal `classify(normalizedAttributes, registryEntry)` two-argument
 * shape the plan describes still works.
 */
export interface ClassifyOptions {
  displayName?: string;
  image?: string;
}

const SPELL_PERCENT_BY_RARITY: Record<Rarity, number> = {
  Common: 70,
  Rare: 70,
  Epic: 50,
  Legendary: 30,
  Mythic: 30,
};

function rollSparseType(seed: string, rarity: Rarity): CardType {
  const roll = hashRoll(`${seed}:sparse-type`);
  return roll < SPELL_PERCENT_BY_RARITY[rarity] ? "Spell" : "Artifact";
}

function deriveTicker(collectionSlug: string): string {
  const alnum = collectionSlug.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return `$${alnum.slice(0, 10) || "CARD"}`;
}

function defaultName(
  registryEntry: CollectionRegistryEntry,
  rarity: Rarity,
): string {
  return `${registryEntry.displayName} (${rarity})`;
}

interface DerivedStats {
  manaCost: number;
  attack?: number;
  health?: number;
  durability?: number;
}

function applyCostCurveOverride(
  registryEntry: CollectionRegistryEntry,
  rarity: Rarity,
  stats: DerivedStats,
): DerivedStats {
  const override = registryEntry.costCurveOverride?.[rarity];
  if (!override) return stats;
  return {
    manaCost: override.manaCost ?? stats.manaCost,
    attack: override.attack ?? stats.attack,
    health: override.health ?? stats.health,
    durability: stats.durability,
  };
}

function pushUniqueKeyword(keywords: Keyword[], keyword: Keyword): void {
  if (!keywords.includes(keyword)) keywords.push(keyword);
}

export function classify(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
  opts: ClassifyOptions = {},
): CardDefinition {
  if (!normalized.rarity) {
    throw new Error(
      `classify: normalized attributes have no recognized Rarity (collection "${registryEntry.collectionSlug}")`,
    );
  }
  const rarity = normalized.rarity;
  const id = designKey(normalized, registryEntry, opts.displayName);
  const rich = isRichDesign(normalized, registryEntry);

  const type: CardType =
    registryEntry.typeOverride ??
    (rich ? "Creature" : rollSparseType(id, rarity));

  const stats = applyCostCurveOverride(
    registryEntry,
    rarity,
    baseStatsForRarity(type, rarity),
  );

  const keywords: Keyword[] = [];
  const effects: CardEffectBinding[] = [];

  if (type === "Creature") {
    const baseline = pickBaselineKeyword(id, rarity);
    if (baseline) pushUniqueKeyword(keywords, baseline);
  } else if (!rich) {
    // Sparse Spell/Artifact designs draw from the generic effect bank.
    // Rich designs never reach this branch (they classify as Creature
    // unless an explicit `typeOverride` forces otherwise, in which case
    // the bank still doesn't apply — a rich design's effects come only
    // from its lexicon, below).
    effects.push(...pickGenericEffects(id, type, rarity));
  }

  if (rich) {
    const lexiconMatch = applyLexicon(normalized, registryEntry);
    for (const keyword of lexiconMatch.keywords)
      pushUniqueKeyword(keywords, keyword);
    effects.push(...lexiconMatch.effects);
  }

  // A sparse design's `displayName` (if any caller passed one) is one
  // arbitrary representative TOKEN's own numbered name (e.g. "Based Kids
  // #1001") — using it as the shared definition's name would misleadingly
  // imply a single specific card when this one definition actually backs
  // every token of this rarity in the collection. Only a RICH design's
  // name is genuinely per-design and safe to surface here.
  const name = rich
    ? (opts.displayName ?? defaultName(registryEntry, rarity))
    : defaultName(registryEntry, rarity);

  const definition: CardDefinition = {
    id,
    name,
    type,
    manaCost: stats.manaCost,
    ...(stats.attack !== undefined ? { attack: stats.attack } : {}),
    ...(stats.health !== undefined ? { health: stats.health } : {}),
    ...(stats.durability !== undefined ? { durability: stats.durability } : {}),
    keywords,
    effects,
    rarity,
    metadata: {
      image: opts.image ?? PLACEHOLDER_CARD_IMAGE,
      ticker: deriveTicker(registryEntry.collectionSlug),
    },
  };

  return definition;
}
