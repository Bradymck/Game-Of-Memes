import { DEFAULT_RULESET } from "@gom/engine";
import type { ContentRegistry, Ruleset } from "@gom/engine";

/**
 * `BANNED_CARD`, `STARTER_RESTRICTED`, and `PENDING_CARD` are format-level
 * codes (`deck/format.ts`'s `validateDeckAgainstFormat`) — finding #11:
 * that function used to report a banned card or a starter-restricted card
 * both as `TOO_MANY_COPIES`, which is simply the wrong code (neither
 * violation has anything to do with copy counts) and made it impossible
 * for a deck-builder UI to tell the three cases apart to show a different
 * message/fix-it action. `PENDING_CARD` is finding #5's contentVersion
 * enforcement: a deck id whose design isn't in the pinned manifest yet,
 * rejected for a format that doesn't set `allowPending`. All three are
 * declared here (not in `deck/format.ts`) so `DeckErrorCode` stays the
 * single source of truth for every code either function can emit —
 * `deck/format.ts`'s `FormatDeckError` is a type alias of `DeckError`,
 * never a separate parallel enum.
 */
export type DeckErrorCode =
  | "WRONG_SIZE"
  | "UNKNOWN_CARD"
  | "TOO_MANY_COPIES"
  | "BANNED_CARD"
  | "STARTER_RESTRICTED"
  | "PENDING_CARD";

export interface DeckError {
  code: DeckErrorCode;
  message: string;
}

export type ValidateDeckResult =
  { ok: true } | { ok: false; errors: DeckError[] };

const LEGACY_PREFIX = "legacy/";

/**
 * Ids exempt from the per-definition copy cap below. Per the plan's fixed
 * deck rules: "generic (collapsed) definitions have no per-definition
 * cap" because each one already represents an individually-scarce real
 * NFT (`legacy/<contract>-<tokenId>`, from `adapters/legacyCards.ts`) — a
 * player can never actually hold two copies of the exact same token, so
 * there is nothing for a copy cap to police. `isGenericDefinitionId`
 * checks the `"legacy/"` prefix today; a future non-legacy generic source
 * (e.g. `packages/content`'s own sparse-collection collapsing) would add
 * its own recognizable prefix/marker here rather than replacing this
 * check.
 */
/** Stage 2a addition: the classifier's own collapsed-sparse-design ids
 * (`classifier/designKey.ts`'s `"<collectionSlug>/<rarity>-generic"`
 * shape) are exactly the same "one shared definition backs many
 * individually-scarce real NFTs" case `legacy/`-prefixed ids already
 * are — a based-kids Common collapses hundreds of distinct tokenIds onto
 * one `"based-kids/common-generic"` definition, so a 30-card deck of nothing
 * but that one id is exactly as legal as 30 different `legacy/` tokens,
 * for the same reason. A RICH design's id never ends in `-generic` (see
 * `designKey.ts`), so this check can't accidentally exempt a genuinely
 * scarce rich card. */
const GENERIC_DESIGN_SUFFIX = "-generic";

export function isGenericDefinitionId(definitionId: string): boolean {
  if (definitionId.startsWith(LEGACY_PREFIX)) return true;
  const lastSegment = definitionId.slice(definitionId.lastIndexOf("/") + 1);
  return lastSegment.endsWith(GENERIC_DESIGN_SUFFIX);
}

function copyCapFor(rarity: string): number {
  return rarity === "Legendary" || rarity === "Mythic" ? 1 : 2;
}

/**
 * One pure function, usable by both the deck builder UI (stage 3b) and
 * (later) the match server, per the plan's "one pure function" rule.
 * Enforces exactly `rules.deckSize` cards, every id resolving in
 * `registry`, and the max-copies-per-definition rule above — nothing
 * else. Collects every violation rather than stopping at the first, so a
 * deck builder can show a player everything wrong with a deck in one
 * pass.
 */
export function validateDeck(
  deck: string[],
  registry: ContentRegistry,
  rules: Ruleset = DEFAULT_RULESET,
): ValidateDeckResult {
  const errors: DeckError[] = [];

  if (deck.length !== rules.deckSize) {
    errors.push({
      code: "WRONG_SIZE",
      message: `Deck has ${deck.length} card(s); ruleset requires exactly ${rules.deckSize}.`,
    });
  }

  const counts = new Map<string, number>();
  const unknownIds = new Set<string>();

  for (const definitionId of deck) {
    if (!registry.has(definitionId)) {
      unknownIds.add(definitionId);
      continue;
    }
    counts.set(definitionId, (counts.get(definitionId) ?? 0) + 1);
  }

  for (const definitionId of unknownIds) {
    errors.push({
      code: "UNKNOWN_CARD",
      message: `Unknown card definition "${definitionId}".`,
    });
  }

  for (const [definitionId, count] of counts) {
    if (isGenericDefinitionId(definitionId)) continue;
    const definition = registry.get(definitionId)!;
    const cap = copyCapFor(definition.rarity);
    if (count > cap) {
      errors.push({
        code: "TOO_MANY_COPIES",
        message: `"${definitionId}" appears ${count} time(s); max ${cap} allowed for rarity ${definition.rarity}.`,
      });
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true };
}
