import type { CardDefinition } from "@gom/engine";
import { PLACEHOLDER_CARD_IMAGE as PLACEHOLDER_IMAGE } from "../constants";

/**
 * Synthetic, non-collectible summon tokens — small vanilla `CardDefinition`s
 * that only ever enter play via another card's `summon` effect (nothing
 * puts them in a deck directly), per the plan's "Synthetic cards" section.
 * Distinct from `starter.ts`'s `STARTER_SET` (a full playable card pool
 * every wallet can build a deck from): these exist purely so a
 * `summon`-effect `definitionId` always resolves.
 *
 * `"synthetic/"`-prefixed ids, mirroring `adapters/legacyCards.ts`'s
 * `"legacy/"` convention for a different kind of definition that isn't
 * meant to be deck-built directly. NOTE: the plan's own text additionally
 * asks for a `source.kind: "synthetic"` field on every synthetic/starter
 * definition — `@gom/engine`'s real, already-implemented `CardDefinition`
 * type (`packages/engine/src/types/cards.ts`) has no `source` field at
 * all, and this stage is barred from touching `packages/engine`. The id
 * prefix is this package's own substitute for that same distinction,
 * consistent with the prefix convention `validateDeck.ts`'s
 * `isGenericDefinitionId` already uses.
 *
 * Any `ContentRegistry` built for real play (stage 2b's `/api/collection`,
 * the match server, `packages/ai`'s sim fixtures) must include these
 * alongside `STARTER_SET` and every ingested collection's generated
 * definitions — see `ALWAYS_AVAILABLE_DEFINITIONS` below and this
 * package's `index.ts`.
 */

const SYNTHETIC_TICKER = "$TOKEN";

export const SYNTHETIC_TOKENS: CardDefinition[] = [
  {
    id: "synthetic/token-1-1",
    name: "Forged Copy",
    type: "Creature",
    manaCost: 1,
    attack: 1,
    health: 1,
    keywords: [],
    effects: [],
    rarity: "Common",
    metadata: { image: PLACEHOLDER_IMAGE, ticker: SYNTHETIC_TICKER },
  },
];

/** Every definition that must be resolvable in ANY `ContentRegistry`
 * regardless of which wallet/collections are involved: the free starter
 * set plus every synthetic summon token. Deliberately does NOT include
 * `common-pup` twice — `STARTER_SET` already is the starter set;
 * `SYNTHETIC_TOKENS` are the additional non-deckbuildable tokens content's
 * own lexicon (`jbm-ohio-city`'s "forgery" mapping) summons. Consumers
 * still need to add their own ingested/generated collection definitions on
 * top of this — see the full read path this stage's `STATE.md` hands off
 * to stage 2b.
 */
export function syntheticTokenIds(): string[] {
  return SYNTHETIC_TOKENS.map((definition) => definition.id);
}
