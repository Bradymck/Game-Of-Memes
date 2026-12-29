import type {
  ArtifactView,
  CardInstanceView,
  CardType,
  ContentRegistry,
  GraveyardCardView,
  Keyword,
  MinionView,
  Rarity,
} from "@gom/engine";

/**
 * Maps the engine's hidden-info-safe `PlayerView` shapes (`CardInstanceView`,
 * `MinionView`, `ArtifactView`, ...) plus a `ContentRegistry` lookup into
 * exactly what the presentational components need to render a card: name,
 * image, ticker, stats, rarity, keywords, and the legality flags the view
 * already computed (`canPlay`/`canAttack`/`requiresTarget`).
 *
 * This is the ONLY place `apps/web` reads `CardDefinition` fields (name,
 * image, ticker, rarity) for a live match — components never touch a
 * `ContentRegistry` directly, and never compute rules (mana/board-cap/
 * targeting) themselves; those come straight from the view.
 */

/** Lowercase, CSS-class-friendly form of the engine's `Rarity` enum — the
 * UI's existing rarity color/border maps were already keyed this way. */
export type RarityKey = "common" | "rare" | "epic" | "legendary" | "mythic";

export function toRarityKey(rarity: Rarity): RarityKey {
  return rarity.toLowerCase() as RarityKey;
}

export const PLACEHOLDER_IMAGE = "/placeholder.svg";

export interface HandCardViewModel {
  instanceId: string;
  definitionId: string;
  name: string;
  image: string;
  ticker: string;
  manaCost: number;
  type: CardType;
  /** Undefined for Spell/Artifact — mirrors `CardDefinition.attack`. */
  attack?: number;
  health?: number;
  rarity: RarityKey;
  canPlay: boolean;
  requiresTarget: boolean;
  /** Short player-facing explanation when `!canPlay` for a non-mana reason
   * (e.g. a minion-only spell with no minions on either board). */
  unplayableReason?: string;
}

export interface MinionViewModel {
  instanceId: string;
  definitionId: string;
  ownerId: string;
  name: string;
  image: string;
  rarity: RarityKey;
  attack: number;
  health: number;
  maxHealth: number;
  keywords: Keyword[];
  canAttack: boolean;
  attacksRemaining: number;
  divineShieldActive: boolean;
  frozen: boolean;
  silenced: boolean;
}

export interface ArtifactViewModel {
  instanceId: string;
  definitionId: string;
  name: string;
  image: string;
  durabilityRemaining: number | null;
}

export interface GraveyardCardViewModel {
  instanceId: string;
  definitionId: string;
  name: string;
  image: string;
}

/**
 * Stage 2b: every published (non-starter) definition's art renders
 * through the same-origin `/api/card-image` proxy, allowlisted by
 * definition id server-side — never a third-party URL embedded directly
 * in a page an opponent's browser loads (per the plan's "Art" rule). A
 * starter-set id (no `"/"` — see `deck/facets.ts`'s own convention for
 * this exact check) already points at a local static asset
 * (`starter.ts`'s `PLACEHOLDER_CARD_IMAGE`, `/placeholder.svg`) with
 * nothing to proxy.
 */
export function cardImageSrc(
  definitionId: string,
  fallbackImage: string,
): string {
  if (!definitionId.includes("/")) return fallbackImage || PLACEHOLDER_IMAGE;
  return `/api/card-image?id=${encodeURIComponent(definitionId)}`;
}

function lookupOrFallback(
  registry: ContentRegistry,
  definitionId: string,
): { name: string; image: string; ticker: string; rarity: RarityKey } {
  const def = registry.get(definitionId);
  if (!def) {
    // A definition can be legitimately missing mid-transition (e.g. a
    // content version bump) — render an honest "unknown card" placeholder
    // rather than throwing and taking the whole board down with it.
    return {
      name: "Unknown Card",
      image: PLACEHOLDER_IMAGE,
      ticker: "",
      rarity: "common",
    };
  }
  return {
    name: def.name,
    image: cardImageSrc(def.id, def.metadata.image),
    ticker: def.metadata.ticker,
    rarity: toRarityKey(def.rarity),
  };
}

export function toHandCardViewModel(
  card: CardInstanceView,
  registry: ContentRegistry,
  /** When given, overrides `card.canPlay` — pass the AUTHORITATIVE
   * `canPlayInstance(legalCommands, card.instanceId)` (see
   * `lib/targeting.ts`) whenever `card` might have come from an animation-
   * lagged `PlayerView` (i.e. always, in `game-board.tsx`). Omitted by
   * callers (mulligan screen, tests) that don't need a play affordance at
   * all, or that already hold an authoritative view directly. */
  canPlayOverride?: boolean,
  unplayableReason?: string,
): HandCardViewModel {
  const { name, image, ticker, rarity } = lookupOrFallback(
    registry,
    card.definitionId,
  );
  const def = registry.get(card.definitionId);
  const canPlay = canPlayOverride ?? card.canPlay;
  return {
    instanceId: card.instanceId,
    definitionId: card.definitionId,
    name,
    image,
    ticker,
    manaCost: card.manaCost,
    type: card.type,
    attack: def?.attack,
    health: def?.health,
    rarity,
    canPlay,
    requiresTarget: card.requiresTarget,
    ...(unplayableReason && !canPlay ? { unplayableReason } : {}),
  };
}

export function toMinionViewModel(
  minion: MinionView,
  registry: ContentRegistry,
  /** When given, overrides `minion.canAttack` — pass the AUTHORITATIVE
   * `canAttackInstance(legalCommands, minion.instanceId)` (see
   * `lib/targeting.ts`), for the same lagged-view reason as
   * `toHandCardViewModel`'s `canPlayOverride`. */
  canAttackOverride?: boolean,
): MinionViewModel {
  const { name, image, rarity } = lookupOrFallback(
    registry,
    minion.definitionId,
  );
  return {
    instanceId: minion.instanceId,
    definitionId: minion.definitionId,
    ownerId: minion.ownerId,
    name,
    image,
    rarity,
    attack: minion.attack,
    health: minion.health,
    maxHealth: minion.maxHealth,
    keywords: minion.keywords,
    canAttack: canAttackOverride ?? minion.canAttack,
    attacksRemaining: minion.attacksRemaining,
    divineShieldActive: minion.divineShieldActive,
    frozen: minion.frozen,
    silenced: minion.silenced,
  };
}

export function toArtifactViewModel(
  artifact: ArtifactView,
  registry: ContentRegistry,
): ArtifactViewModel {
  const { name, image } = lookupOrFallback(registry, artifact.definitionId);
  return {
    instanceId: artifact.instanceId,
    definitionId: artifact.definitionId,
    name,
    image,
    durabilityRemaining: artifact.durabilityRemaining,
  };
}

export function toGraveyardViewModel(
  card: GraveyardCardView,
  registry: ContentRegistry,
): GraveyardCardViewModel {
  const { name, image } = lookupOrFallback(registry, card.definitionId);
  return {
    instanceId: card.instanceId,
    definitionId: card.definitionId,
    name,
    image,
  };
}
