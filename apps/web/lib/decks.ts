import { DEFAULT_RULESET } from "@gom/engine";
import type { ContentRegistry, Ruleset } from "@gom/engine";
import {
  STARTER_SET,
  adaptLegacyCards,
  createRegistry,
  validateDeck,
} from "@gom/content";
import type { DeckError, LegacyCard, ValidateDeckResult } from "@gom/content";
import { createRng, fisherYates } from "@gom/engine";

/**
 * Deck-building helpers for the local (solo) match runtime
 * (`localMatch.ts`). Two sources, per the plan's Phase 3 slice:
 *
 *   `getStarterDeck` — a wallet with zero/sparse NFTs, or the AI opponent,
 *   always has a legal deck available from the free starter set.
 *
 *   `buildLegacyDeck` — adapts today's `GET /api/cards` read path (the
 *   pre-classifier bridge `packages/content/src/adapters/legacyCards.ts`
 *   provides) into a deck, topping up with starter cards when the wallet
 *   doesn't own 30 legal cards yet. This is explicitly NOT the old
 *   behavior it replaces: the old client silently padded a short
 *   collection by duplicating a single card up to a magic 25-card count;
 *   this always tops up with a VARIED, cap-respecting slice of the
 *   starter set and reports exactly how many of each it used, in `info`.
 */

/** `packages/ai/sim/deckSampler.ts` has the same "cap-then-shuffle-then-
 * slice" algorithm, but it lives under `packages/ai`'s `sim/` directory —
 * dev/ops tooling deliberately NOT part of that package's published
 * `"."` export (see that file's own doc comment), so it isn't importable
 * from here. Small enough to keep a second, browser-safe copy rather than
 * reach past a package's declared export surface. */
function copyCapFor(rarity: string): number {
  return rarity === "Legendary" || rarity === "Mythic" ? 1 : 2;
}

/** Every legal copy of every `STARTER_SET` id, in `STARTER_SET`'s own
 * order, skipping any id in `exclude`. */
function starterPool(exclude: ReadonlySet<string> = new Set()): string[] {
  const pool: string[] = [];
  for (const def of STARTER_SET) {
    if (exclude.has(def.id)) continue;
    for (let i = 0; i < copyCapFor(def.rarity); i++) pool.push(def.id);
  }
  return pool;
}

export interface StarterDeck {
  registry: ContentRegistry;
  deck: string[];
}

/**
 * A legal, seeded `rules.deckSize`-card sample of the free starter set —
 * available to every wallet (and used to build the AI opponent's own
 * deck), per the plan's "Synthetic cards" section.
 */
export function getStarterDeck(
  seed: string,
  rules: Ruleset = DEFAULT_RULESET,
): StarterDeck {
  const registry = createRegistry(STARTER_SET);
  const pool = starterPool();
  const rng = createRng(seed, 0);
  const deck = fisherYates(pool, rng).slice(0, rules.deckSize);
  return { registry, deck };
}

export interface BuildLegacyDeckInfo {
  /** How many of the wallet's own (legacy-adapted) cards made it into the
   * deck. Each is one specific NFT, so this is also the count of distinct
   * on-chain tokens used. */
  ownedCount: number;
  /** How many starter-set cards were added to reach `rules.deckSize`
   * because the wallet didn't own enough legal cards of its own. Zero
   * means the deck is 100% the wallet's own collection. */
  starterFillerCount: number;
  /** True if the wallet owns MORE than `rules.deckSize` cards and the
   * deck had to be truncated to fit — which of the owned cards got cut is
   * NOT chosen here (this module doesn't have deck-builder UI opinions);
   * stage 3b's deck builder decides that. */
  truncated: boolean;
  validation: ValidateDeckResult;
}

export interface BuildLegacyDeckResult {
  registry: ContentRegistry;
  deck: string[];
  info: BuildLegacyDeckInfo;
}

function randomSeed(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Adapts a wallet's `GET /api/cards` response into a deck: every owned
 * card becomes one deck slot (via `adaptLegacyCards`), topped up with
 * starter-set fillers if the wallet owns fewer than `rules.deckSize` legal
 * cards, or truncated if it owns more. Always runs the result through
 * `validateDeck` and reports the outcome in `info.validation` rather than
 * throwing — a caller (stage 3b's deck builder) decides how to surface a
 * still-invalid deck to the player.
 *
 * Filler is a SEEDED SHUFFLE of the starter pool, not a fixed leading
 * slice — `starterPool()` is built in `STARTER_SET`'s own declaration
 * order, so `.slice(0, fillerNeeded)` used to hand every wallet needing,
 * say, 6 filler cards the exact same 6 (whichever definitions happen to
 * come first in `starter.ts`), invisibly, every single time. `seed`
 * defaults to a fresh random one (this is cosmetic variety, not gameplay
 * determinism the way a match's own RNG is) but accepts an explicit one so
 * a caller (tests; a future "reshuffle" affordance) can get a reproducible
 * result.
 */
export function buildLegacyDeck(
  cards: LegacyCard[],
  rules: Ruleset = DEFAULT_RULESET,
  seed: string = randomSeed(),
): BuildLegacyDeckResult {
  const { definitions, instances } = adaptLegacyCards(cards);
  const registry = createRegistry([...definitions, ...STARTER_SET]);

  let ownedIds = instances.map((instance) => instance.definitionId);
  const truncated = ownedIds.length > rules.deckSize;
  if (truncated) ownedIds = ownedIds.slice(0, rules.deckSize);

  const fillerNeeded = Math.max(0, rules.deckSize - ownedIds.length);
  const starterFiller =
    fillerNeeded > 0
      ? fisherYates(starterPool(), createRng(seed, 0)).slice(0, fillerNeeded)
      : [];

  const deck = [...ownedIds, ...starterFiller];
  const validation = validateDeck(deck, registry, rules);

  return {
    registry,
    deck,
    info: {
      ownedCount: ownedIds.length,
      starterFillerCount: starterFiller.length,
      truncated,
      validation,
    },
  };
}

export type { DeckError, LegacyCard, ValidateDeckResult };
