import type { CardDefinition, Rarity } from "@gom/engine";
import { CardDefinitionSchema, CardInstanceSchema } from "../schema";
import type { CardInstance } from "../schema";

/**
 * The exact shape `GET /api/cards` (`apps/web/app/api/cards/route.ts`)
 * returns per card TODAY, trimmed to the fields this adapter reads. That
 * route no longer returns (or reads) any token market data at all — its
 * `attack`/`health`/`mana`/`rarity` are derived purely from the on-chain
 * `getTokenRarity()` value via this package's own `baseStatsForRarity`
 * table, per the plan's "Rarity source of truth" rule. This adapter stays
 * a thin, trusting bridge to that read path (it does not itself compute
 * stats or re-derive rarity beyond string-casing) rather than a place to
 * grow new logic — the full classifier in Phase 2 is that place.
 *
 * The field TYPES below are what a well-formed row looks like — they are
 * NOT a runtime guarantee. This is an external API response crossing a
 * trust boundary (network JSON, no compile-time enforcement); a malformed
 * upstream row (a stringified `mana`, a `null` `image`, etc.) is real
 * input this adapter must survive, not a case TypeScript already ruled
 * out. See `adaptLegacyCards`'s own doc comment for how that's handled.
 */
export interface LegacyCard {
  id: string;
  name: string;
  image: string;
  /** Lower-case today: "common" | "rare" | "epic" | "legendary" |
   * "mythic" — `route.ts`'s `GET` handler derives this from the on-chain
   * `getTokenRarity()` value via `@gom/content`'s own
   * `rarityFromOnChainValue`, then lower-cases that result before
   * returning it; there is no `rarityMap` in that route (removed along
   * with the rest of the token-market-derived stats — see this package's
   * `baseStatsForRarity`, the actual trust boundary now). Anything
   * unrecognized maps to `"Common"` rather than throwing; a legacy read
   * path is exactly the place to be lenient about upstream data shape
   * drift. */
  rarity: string;
  attack: number;
  health: number;
  mana: number;
  ticker: string;
  contractAddress: string;
  tokenId: string;
}

/** One input row this adapter refused to turn into a definition/instance,
 * and why — surfaced to callers (today: `apps/web/lib/decks.ts`) instead
 * of silently vanishing, so a wallet with e.g. one malformed card sees
 * 29 cards instead of a confusing gap with no explanation anywhere. */
export interface DroppedLegacyCard {
  card: LegacyCard;
  reason: string;
}

export interface AdaptLegacyCardsResult {
  definitions: CardDefinition[];
  instances: CardInstance[];
  dropped: DroppedLegacyCard[];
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

function summarizeZodError(error: {
  issues: { path: PropertyKey[]; message: string }[];
}): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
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
 * Every candidate definition and instance is validated through the SAME
 * `CardDefinitionSchema`/`CardInstanceSchema` the rest of `@gom/content`
 * (and the full content pipeline) hold every card to — previously this
 * function built the object literals directly and handed them straight to
 * the engine, so a malformed upstream row (a stringified `mana`, a `null`
 * `image`, ...) would have sailed past `LegacyCard`'s TYPE annotations
 * (which don't exist at runtime) and landed inside `MatchState` itself,
 * where a non-number `manaCost` breaks arithmetic in ways that are hard to
 * trace back to "one bad API row". A row that fails validation is DROPPED
 * (both its definition and its instance — a card the engine can't trust
 * the definition of has nothing safe to instantiate either) and reported
 * in `dropped`, never silently included.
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
  const dropped: DroppedLegacyCard[] = [];

  for (const card of cards) {
    const definitionId = legacyDefinitionId(card.contractAddress, card.tokenId);

    if (!definitionsById.has(definitionId)) {
      const candidateDefinition = {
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
      };
      const result = CardDefinitionSchema.safeParse(candidateDefinition);
      if (!result.success) {
        dropped.push({
          card,
          reason: `invalid definition (${summarizeZodError(result.error)})`,
        });
        continue;
      }
      definitionsById.set(definitionId, result.data);
    }

    const candidateInstance = {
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
    };
    const instanceResult = CardInstanceSchema.safeParse(candidateInstance);
    if (!instanceResult.success) {
      dropped.push({
        card,
        reason: `invalid instance (${summarizeZodError(instanceResult.error)})`,
      });
      continue;
    }
    instances.push(instanceResult.data);
  }

  return {
    definitions: [...definitionsById.values()],
    instances,
    dropped,
  };
}
