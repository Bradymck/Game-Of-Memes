import { DEFAULT_RULESET } from "@gom/engine";
import type { CardDefinition, ContentRegistry, Ruleset } from "@gom/engine";
import {
  STARTER_SET,
  createRegistry,
  fillWithStarterCards,
  isGenericDefinitionId,
  isStarterDefinitionId,
  loadPublishedContent,
  UNRESTRICTED_FORMAT,
  validateDeckAgainstFormat,
} from "@gom/content";
import type {
  CardInstance,
  DeckFormat,
  FormatValidationResult,
} from "@gom/content";
import { createRng, fisherYates } from "@gom/engine";
import type { DeckEntry } from "@gom/protocol";

/**
 * Deck-building helpers for the local (solo) match runtime
 * (`localMatch.ts`) and the online lobby. Three sources, per the plan's
 * Phase 2 stage 2b slice:
 *
 *   `getStarterDeck` — a wallet with zero/sparse NFTs always has a legal
 *   deck available from the free starter set.
 *
 *   `getAiDeck` — the AI opponent's deck, sampled from the FULL published
 *   content catalog (`loadPublishedContent()`) plus the starter set, not
 *   just the starter set alone — stage 2a's real classified cards give
 *   solo practice actual variety instead of the AI only ever playing
 *   vanilla starter cards.
 *
 *   `buildCollectionDeck` — builds a deck from a wallet's OWN resolved
 *   collection (`/api/collection`'s `{instances, definitions}`, via
 *   `useCollection`), topping up with starter cards when short. Replaces
 *   the pre-classifier `buildLegacyDeck`/`adaptLegacyCards` bridge
 *   (deleted this stage) now that the real content pipeline is wired in.
 */

/** Every legal copy of every `STARTER_SET` id, in `STARTER_SET`'s own
 * order — used both as AI/starter-deck sample pool and as the fill pool
 * `fillWithStarterCards` draws from for a short collection deck. */
function starterPool(): readonly CardDefinition[] {
  return STARTER_SET;
}

export interface StarterDeck {
  registry: ContentRegistry;
  deck: string[];
}

/**
 * A legal, seeded `rules.deckSize`-card sample of the free starter set —
 * available to every wallet, per the plan's "Synthetic cards" section.
 */
export function getStarterDeck(
  seed: string,
  rules: Ruleset = DEFAULT_RULESET,
): StarterDeck {
  const registry = createRegistry(STARTER_SET);
  const pool: string[] = [];
  for (const def of STARTER_SET) {
    const cap = def.rarity === "Legendary" || def.rarity === "Mythic" ? 1 : 2;
    for (let i = 0; i < cap; i++) pool.push(def.id);
  }
  const rng = createRng(seed, 0);
  const deck = fisherYates(pool, rng).slice(0, rules.deckSize);
  return { registry, deck };
}

/**
 * The AI opponent's deck: a seeded sample of the ENTIRE published content
 * catalog (every generated collection definition, per `loadPublishedContent()`)
 * plus the starter set — not just starter cards, so solo practice actually
 * exercises the real classified card pool. Same simplified "2 copies max,
 * 1 for Legendary/Mythic, for every definition" cap `packages/ai/sim/
 * deckSampler.ts` already documents as its own deliberate stand-in for
 * `packages/content`'s real generic-id exemption — reasonable here too:
 * the AI has no real per-token ownership to model, it just needs a varied,
 * always-legal deck.
 */
export function getAiDeck(
  seed: string,
  rules: Ruleset = DEFAULT_RULESET,
): StarterDeck {
  const content = loadPublishedContent();
  const pool: string[] = [];
  for (const def of content.definitions) {
    const cap = def.rarity === "Legendary" || def.rarity === "Mythic" ? 1 : 2;
    for (let i = 0; i < cap; i++) pool.push(def.id);
  }
  const rng = createRng(seed, 0);
  const deck = fisherYates(pool, rng).slice(0, rules.deckSize);
  return { registry: content.registry, deck };
}

/**
 * The one registry a caller composing a match from TWO independently-
 * sourced decks needs — e.g. `app/page.tsx`'s solo match (player: starter
 * or a wallet's own collection; AI: `getAiDeck`'s full-catalog sample) and
 * `app/play/online/page.tsx`'s local rendering (this seat's own deck, but
 * the OPPONENT's cards may come from a different collection entirely).
 * Neither side's own narrower registry (starter-only, or one wallet's own
 * referenced definitions) is guaranteed to resolve the OTHER side's ids —
 * built from `loadPublishedContent()`'s full definition list (already a
 * superset of the starter set) plus `extraDefinitions` for anything only
 * ONE side can produce that isn't in the static published snapshot yet
 * (a wallet's own `pending` instance — still a real, freshly-classified
 * `CardDefinition`, just not rolled into a publish yet; see
 * `useCollection`'s/`/api/collection`'s own `pending` field).
 */
export function fullCatalogRegistry(
  extraDefinitions: readonly CardDefinition[] = [],
): ContentRegistry {
  const content = loadPublishedContent();
  return createRegistry([...content.definitions, ...extraDefinitions]);
}

export interface CollectionForDeck {
  instances: CardInstance[];
  /** Every definition an instance can reference, PLUS the starter set —
   * exactly `useCollection`'s/`/api/collection`'s own `definitions`. */
  definitions: CardDefinition[];
}

export interface BuildCollectionDeckInfo {
  /** How many of the wallet's own resolved instances made it into the
   * deck (after excluding pending ones, if the format disallows them, and
   * after copy-cap enforcement for non-generic ids). */
  ownedCount: number;
  /** How many owned instances were excluded because they're `pending`
   * (not yet in the published manifest) and `options.format` doesn't
   * allow pending cards (`allowPending: false` — the online default). */
  pendingExcludedCount: number;
  /** How many starter-set cards were added to reach `rules.deckSize`. */
  starterFillerCount: number;
  /** True if the wallet's eligible collection exceeded `rules.deckSize`
   * and had to be truncated. Which cards got cut is a seeded shuffle,
   * not array order — see `seed`'s own doc. */
  truncated: boolean;
  validation: FormatValidationResult;
}

export interface BuildCollectionDeckResult {
  registry: ContentRegistry;
  /** Phase 2c: a PENDING owned instance's slot is a `PendingDeckEntry`
   * object (`{definitionId, contractAddress, tokenId}`), never a bare
   * string — the online lobby needs the token reference to submit
   * alongside the claim so the match server can independently verify it
   * (`apps/match`'s `resolvePending.ts`); every other slot (published,
   * starter-fill) is still a plain string id. */
  deck: DeckEntry[];
  info: BuildCollectionDeckInfo;
}

function randomSeed(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface BuildCollectionDeckOptions {
  rules?: Ruleset;
  /**
   * `UNRESTRICTED_FORMAT` (default, `allowPending: true`) for solo
   * practice — a card whose design resolved but isn't in the published
   * manifest yet is still playable immediately, art/name-and-all once the
   * owning wallet's own `/api/collection` response carries the vendor-
   * resolved metadata. Phase 2c: the ONLINE seat also uses
   * `allowPending: true` now (mirroring `apps/match`'s own
   * `ONLINE_FORMAT`) — a pending instance is no longer excluded here;
   * `buildCollectionDeck` instead emits it as a `PendingDeckEntry` (see
   * `BuildCollectionDeckResult.deck`'s doc comment) carrying the token
   * reference the match server independently verifies
   * (`resolvePending.ts`) before trusting the claim. `allowPending:
   * false` is no longer how a caller opts out of pending cards online —
   * that gate now lives entirely server-side.
   */
  format?: DeckFormat;
}

/**
 * Builds a deck from a wallet's own resolved collection: every eligible
 * owned instance becomes one deck slot — no per-definition cap for
 * generic (collapsed) ids (`isGenericDefinitionId`, e.g.
 * `"based-kids/common-generic"` — each instance is still a real, distinct
 * NFT even though many collapse onto one shared definition), capped at 2
 * (1 for Legendary/Mythic) for a rich id, exactly `validateDeck`'s own
 * rule — applied here too so a wallet owning, say, five copies of the
 * same rich Legendary never gets handed four unusable extras before
 * starter fill runs. Tops up to `rules.deckSize` with `fillWithStarterCards`
 * when short, truncates (after a seeded shuffle, not a fixed slice) when
 * the wallet owns more than a full deck's worth. Always runs the result
 * through `validateDeckAgainstFormat` and reports the outcome in
 * `info.validation` rather than throwing.
 */
export function buildCollectionDeck(
  collection: CollectionForDeck,
  seed: string = randomSeed(),
  options: BuildCollectionDeckOptions = {},
): BuildCollectionDeckResult {
  const rules = options.rules ?? DEFAULT_RULESET;
  const format = options.format ?? UNRESTRICTED_FORMAT;
  const allowPending = format.allowPending ?? false;

  const registry = createRegistry(collection.definitions);

  const eligibleInstances = allowPending
    ? collection.instances
    : collection.instances.filter((instance) => instance.pending !== true);
  const pendingExcludedCount =
    collection.instances.length - eligibleInstances.length;

  // Seeded shuffle BEFORE slot/cap assignment: which of a wallet's owned
  // instances end up in a truncated deck (more than `rules.deckSize`
  // eligible) is reproducible-but-varied, not just "whichever the API
  // happened to list first" every time.
  const shuffled = fisherYates([...eligibleInstances], createRng(seed, 0));

  // Phase 2c: a PENDING instance's token reference (`contractAddress`/
  // `tokenId`), keyed by its OWN `definitionId` — a pending id is always
  // this wallet's own real, distinct NFT (never a generic/collapsed
  // shared id), so at most one owned instance ever maps to a given
  // pending id. Consulted below to turn that one slot into a
  // `PendingDeckEntry` instead of a bare string.
  const pendingRefById = new Map<
    string,
    { contractAddress: string; tokenId: string }
  >();

  const copyCounts = new Map<string, number>();
  const ownedIds: string[] = [];
  for (const instance of shuffled) {
    const id = instance.definitionId;
    if (instance.pending) {
      pendingRefById.set(id, {
        contractAddress: instance.contractAddress,
        tokenId: instance.tokenId,
      });
    }
    if (isGenericDefinitionId(id)) {
      ownedIds.push(id);
      continue;
    }
    const definition = registry.get(id);
    const cap =
      definition?.rarity === "Legendary" || definition?.rarity === "Mythic"
        ? 1
        : 2;
    const count = copyCounts.get(id) ?? 0;
    if (count < cap) {
      ownedIds.push(id);
      copyCounts.set(id, count + 1);
    }
    // Else: this specific NFT can't add a legal extra copy of `id` to
    // THIS deck — it simply isn't included, same as a deck builder UI
    // graying out a card once its cap is reached.
  }

  const truncated = ownedIds.length > rules.deckSize;
  const capped = truncated ? ownedIds.slice(0, rules.deckSize) : ownedIds;

  const starterFillerStart = capped.length;
  const idDeck = fillWithStarterCards(capped, rules.deckSize, starterPool());
  const starterFillerCount = idDeck.length - starterFillerStart;

  const validation = validateDeckAgainstFormat(idDeck, registry, format, rules);

  const deck: DeckEntry[] = idDeck.map((id) => {
    const ref = pendingRefById.get(id);
    return ref ? { definitionId: id, ...ref } : id;
  });

  return {
    registry,
    deck,
    info: {
      ownedCount: capped.length,
      pendingExcludedCount,
      starterFillerCount,
      truncated,
      validation,
    },
  };
}

export { isStarterDefinitionId };
export type { DeckFormat, FormatValidationResult };
