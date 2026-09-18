import type {
  CardDefinition,
  CardEffectBinding,
  CardType,
  Keyword,
  Rarity,
} from "@gom/engine";
import type { CollectionRegistryEntry } from "../registry/schema";
import { PLACEHOLDER_CARD_IMAGE } from "../constants";
import { getDesignOverride } from "../registry/designs/index";
import type { NormalizedAttributes } from "./normalize";
import {
  designKey,
  editionDisplayName,
  isRichDesign,
  richDesignNameSlug,
} from "./designKey";
import { fnv1a32 } from "./hash";
import { pickBaselineKeyword } from "./keywordPool";
import { pickGenericEffects, pickCreatureBattlecry } from "./effectBank";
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
  /**
   * Phase 2c: the vendor's own resolved design identity
   * (`vendor/objectId.ts`'s hex form) — required whenever this design
   * resolves rich (see `designKey.ts`'s `DesignKeyOptions.computedMetadataId`
   * doc comment for why this replaced the old name-collision suffix
   * entirely: identity is never a function of a picked name anymore).
   */
  computedMetadataId?: string;
  /**
   * Phase 2c: forces the rich/sparse decision for this call instead of
   * recomputing `isRichDesign` from `normalized` alone. Set by the
   * owned/pending-token resolution path
   * (`chain/resolveOwnedInstances.ts`, `apps/match`'s
   * `resolvePending.ts`) to the COLLECTION's own registry-level rich flag
   * (`richTraitKeys.length > 0`, or an `editionOverride`) — ground truth:
   * a rich collection's vendor-resolved metadata can legitimately come
   * back with an empty `traits[]` for a token whose full design
   * description the vendor hasn't backfilled yet, and that token must
   * still classify as a Creature of the collection's rich kind (keyed by
   * its own `computedMetadataId`, with only the rarity keyword pool)
   * rather than being silently demoted into the sparse rarity-generic
   * bucket. `undefined` (the ingest/build-time default) lets this
   * function fall back to the real per-sample `isRichDesign` check, which
   * is correct there because a catalog/observed design row always
   * carries its own real traits.
   */
  richOverride?: boolean;
}

/**
 * Step 3's sparse Spell-vs-Artifact roll.
 *
 * REWRITTEN (finding #8): this used to weight the roll by rarity alone
 * (`hashRoll("<designKey>:sparse-type") < percentByRarity[rarity]`,
 * e.g. "Common 70% Spell"). Because a sparse design collapses to exactly
 * ONE definition per (collection, rarity), that was really one coin flip
 * per rarity per collection — real output from this exact bug: `the-
 * cartel`'s three observed rarities all landed "Artifact" by chance, a
 * whole collection with zero Spells. A percentage is not a property of
 * one flip.
 *
 * Fixed to be deterministic by (collection, rarity) via a per-collection
 * PERMUTATION of the full 5-rarity ladder, then alternating type by
 * permuted position: `offset = fnv1a32(collectionSlug) % 5`; a rarity's
 * permuted position is `(ladderIndex(rarity) + offset) % 5`; even
 * position -> Spell, odd -> Artifact. This is a 2-coloring of a 5-CYCLE
 * (positions wrap mod 5), and a cycle of ODD length can never be
 * perfectly bipartite: exactly one adjacent pair in the cycle (wherever
 * it "wraps", e.g. position 4 back to position 0) necessarily shares a
 * color — so a length-2 rarity run CAN land exactly on that one
 * same-parity pair and stay monochromatic (verified with a fast-check
 * counterexample during this rewrite: `("ama0cal", start=1, runLength=2)`
 * lands both rarities on the wrap pair). Every OTHER adjacent pair does
 * alternate, and since there is only ONE non-alternating step around the
 * whole cycle, any run of length >= 3 must span at least one alternating
 * step too and can never be monochromatic — which is finding #8's actual,
 * literal claim: "a collection with >= 3 rarities yields both types" (see
 * `__tests__/properties.test.ts`'s fast-check property, which pins this
 * exact `>= 3` boundary, not `>= 2`). Real ingest data fills a
 * collection's rarities as a growing prefix from Common upward in
 * practice (a collection ingested to Common/Rare/Epic today gains
 * Legendary/Mythic later without ever losing Common/Rare/Epic), so this
 * covers the realistic case well before a collection would ever be stuck
 * at exactly 2 rarities long-term. This trades away the OLD approach's
 * soft global percentage skew (which no longer means anything once
 * collapsed to one flip per rarity) for that guarantee.
 */
const RARITY_LADDER: readonly Rarity[] = [
  "Common",
  "Rare",
  "Epic",
  "Legendary",
  "Mythic",
];

function sparseTypePosition(collectionSlug: string, rarity: Rarity): number {
  const offset = fnv1a32(collectionSlug) % RARITY_LADDER.length;
  const rarityIndex = RARITY_LADDER.indexOf(rarity);
  return (rarityIndex + offset) % RARITY_LADDER.length;
}

function rollSparseType(collectionSlug: string, rarity: Rarity): CardType {
  return sparseTypePosition(collectionSlug, rarity) % 2 === 0
    ? "Spell"
    : "Artifact";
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

/**
 * Finding #2's rotten-riches override: when `registryEntry.editionOverride`
 * matches this design, every stat/keyword-pool/definition-rarity
 * computation below uses `forcedRarity` instead of the design's own
 * on-chain `odds.rarity` — "designs carrying `Edition` (the 5
 * one-of-ones) become Legendary-rarity Creatures" is a deliberate,
 * reviewed DOWNGRADE from these designs' real on-chain rarity (verified:
 * all 5 mint as `Mythic`), documented in `rotten-riches.json`'s own
 * `notes`, not a bug. `designKey`/`isRichDesign` never see this
 * substitution — a design's identity (sparse-vs-rich, its id) is always
 * computed from the REAL `normalized.rarity`/traits; only the definition
 * this function ultimately builds reflects the override.
 */
function effectiveRarity(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
  rarity: Rarity,
): Rarity {
  const override = registryEntry.editionOverride;
  if (!override) return rarity;
  const value = normalized.custom[override.traitKey];
  return typeof value === "string" && value.length > 0
    ? override.forcedRarity
    : rarity;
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
  const rich = opts.richOverride ?? isRichDesign(normalized, registryEntry);
  const id = designKey(normalized, registryEntry, {
    displayName: opts.displayName,
    computedMetadataId: opts.computedMetadataId,
    rich,
  });
  const rarity = effectiveRarity(normalized, registryEntry, normalized.rarity);

  const type: CardType =
    registryEntry.typeOverride ??
    (rich ? "Creature" : rollSparseType(registryEntry.collectionSlug, rarity));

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
    // from its lexicon/per-design-table, below).
    effects.push(...pickGenericEffects(id, type, rarity));
  }

  if (rich) {
    // (a) trait-value-keyed, closed-dictionary mappings — still the
    // right mechanism for e.g. `mythic-y2kgames`'s small, fully-known
    // `game` vocabulary.
    const lexiconMatch = applyLexicon(normalized, registryEntry);
    for (const keyword of lexiconMatch.keywords)
      pushUniqueKeyword(keywords, keyword);
    effects.push(...lexiconMatch.effects);

    // (b) the OPTIONAL reviewed per-design table, keyed on the design's
    // own picked NAME SLUG (`richDesignNameSlug` — the same slug
    // `designKey` embeds in `id`, MINUS the `computedMetadataId` suffix:
    // this table is curated by a human reading design NAMES, and two
    // designs sharing a name intentionally share one override entry).
    // The only sound way to give one specific character a curated
    // mechanic when the collection's other rich trait (e.g.
    // `vibe-most-wanted`'s `crime`) is free-form prose no closed
    // dictionary could cover. Never used to derive the design's
    // identity/id — only additional keywords/effects layered on top of
    // (a) and the rarity keyword pool.
    const nameSlug = richDesignNameSlug(
      normalized,
      registryEntry,
      opts.displayName,
    );
    const override = getDesignOverride(registryEntry.collectionSlug, nameSlug);
    if (override) {
      for (const keyword of override.keywords ?? [])
        pushUniqueKeyword(keywords, keyword);
      effects.push(...(override.effects ?? []));
    }

    // Finding #9(b): a Legendary/Mythic rich Creature that matched
    // neither the lexicon (a) nor a curated per-design override (b) would
    // otherwise ship completely blank — see `effectBank.ts`'s
    // `CREATURE_BATTLECRY_BANK` doc comment for exactly why this is
    // scoped to Legendary/Mythic only (Common/Rare/Epic staying vanilla
    // besides the baseline keyword is the plan's own intended behavior,
    // not a gap).
    if (
      type === "Creature" &&
      effects.length === 0 &&
      (rarity === "Legendary" || rarity === "Mythic")
    ) {
      effects.push(...pickCreatureBattlecry(id, rarity));
    }
  }

  // A sparse design's `displayName` (if any caller passed one) is one
  // arbitrary representative TOKEN's own numbered name (e.g. "Based Kids
  // #1001") — using it as the shared definition's name would misleadingly
  // imply a single specific card when this one definition actually backs
  // every token of this rarity in the collection. Only a RICH design's
  // name is genuinely per-design and safe to surface here.
  //
  // Finding NEW-3: an `editionOverride` design's raw `displayName` is
  // ALSO just a per-token numbered label ("Rotten Riches #1") that tells
  // nothing apart from its 4 siblings — `editionDisplayName` folds the
  // design's own edition value in ("Rotten Riches (1 of 1)"), the exact
  // same name `designKey`/`pickDesignName` already used to build `id`
  // above, so a card's displayed name and its id agree on what makes it
  // unique.
  const name = rich
    ? (editionDisplayName(normalized, registryEntry, opts.displayName) ??
      opts.displayName ??
      defaultName(registryEntry, rarity))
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
