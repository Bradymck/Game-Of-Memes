import type { CardDefinition, Rarity } from "@gom/engine";
import type { CardInstance } from "../schema";

/**
 * The exact shape `GET /api/cards` (`apps/web/app/api/cards/route.ts`)
 * returns per card TODAY, trimmed to the fields this adapter reads. That
 * route additionally returns `marketData` on some cards (price/24h
 * change/market cap) — intentionally NOT read here: rarity source of
 * truth in the new engine is the 5-tier enum below, never market stats
 * (per the plan's "Rarity source of truth" rule), and this adapter is a
 * thin bridge to the OLD read path, not a place to grow new logic.
 */
export interface LegacyCard {
  id: string;
  name: string;
  image: string;
  /** Lower-case today: "common" | "rare" | "epic" | "legendary" |
   * "mythic" — see `route.ts`'s `rarityMap`. Anything unrecognized maps to
   * `"Common"` rather than throwing; a legacy read path is exactly the
   * place to be lenient about upstream data shape drift. */
  rarity: string;
  attack: number;
  health: number;
  mana: number;
  ticker: string;
  contractAddress: string;
  tokenId: string;
}

export interface AdaptLegacyCardsResult {
  definitions: CardDefinition[];
  instances: CardInstance[];
}

const LEGACY_PREFIX = "legacy/";

/** Ids built by this adapter always start with this — `validateDeck.ts`
 * uses the same prefix to recognize "one real, already-scarce NFT" ids
 * that are exempt from the normal per-definition copy cap. */
export function legacyDefinitionId(
  contractAddress: string,
  tokenId: string,
): string {
  return `${LEGACY_PREFIX}${contractAddress}-${tokenId}`;
}

const RARITY_BY_LOWERCASE: Record<string, Rarity> = {
  common: "Common",
  rare: "Rare",
  epic: "Epic",
  legendary: "Legendary",
  mythic: "Mythic",
};

function mapRarity(raw: string): Rarity {
  return RARITY_BY_LOWERCASE[raw.toLowerCase()] ?? "Common";
}

/**
 * Maps today's `/api/cards` response into vanilla Creature `CardDefinition`s
 * (no effects, no keywords — the old read path never carried either) plus
 * one `CardInstance` per NFT, keyed `"legacy/<contract>-<tokenId>"` so each
 * real, on-chain-unique token gets its own definition (per the plan's
 * "Definitions keyed by design identity" rule, applied at its simplest:
 * one definition per token, no design-identity collapsing yet — that's
 * `packages/content`'s full classifier, not this stage's thin adapter).
 *
 * Pure and synchronous: no chain calls, no fetch — `apps/web`'s existing
 * `/api/cards` route already did all on-chain verification before this
 * function ever sees a `LegacyCard`.
 */
export function adaptLegacyCards(
  cards: LegacyCard[],
  contentVersion = "0.0.0-legacy",
): AdaptLegacyCardsResult {
  const definitionsById = new Map<string, CardDefinition>();
  const instances: CardInstance[] = [];

  for (const card of cards) {
    const definitionId = legacyDefinitionId(card.contractAddress, card.tokenId);

    if (!definitionsById.has(definitionId)) {
      definitionsById.set(definitionId, {
        id: definitionId,
        name: card.name,
        type: "Creature",
        manaCost: card.mana,
        attack: card.attack,
        health: card.health,
        keywords: [],
        effects: [],
        rarity: mapRarity(card.rarity),
        metadata: { image: card.image, ticker: card.ticker },
      });
    }

    instances.push({
      contractAddress: card.contractAddress,
      chainId: 8453,
      tokenId: card.tokenId,
      definitionId,
      contentVersion,
      // The old read path's `image` IS already this specific token's
      // on-chain art (see `route.ts`'s tokenURI fetch), so it's preserved
      // here too, per the plan's "NFT's own art is preserved on
      // `CardInstance.instanceArt`" rule.
      instanceArt: { image: card.image, name: card.name },
    });
  }

  return {
    definitions: [...definitionsById.values()],
    instances,
  };
}
