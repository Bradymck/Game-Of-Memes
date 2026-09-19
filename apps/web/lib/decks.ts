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
 *
 * REVIEW FINDING #10 (MINOR, fixed) — deploy-skew ordering bug: this used
 * to build the registry from `[...content.definitions, ...
 * extraDefinitions]`. `createRegistry` keys a plain `Map` from that array
 * in order, so a LATER entry with the same `id` silently overwrites an
 * earlier one — `extraDefinitions` (server-derived, e.g. `apps/match`'s
 * `resolvePending.ts` output relayed through `welcome`/`resync`, which can
 * be stale the moment a NEWER `content:publish` ships a real, reviewed
 * definition under that same id once it's no longer pending) came LAST,
 * so a server-derived definition could silently override the correct,
 * currently-published `CardDefinition` for the same id. The published
 * snapshot is the reviewed, versioned source of truth and must always
 * win; `extraDefinitions` exists ONLY to cover ids the published snapshot
 * doesn't have yet. Fixed by filtering `extraDefinitions` down to ids
 * absent from the published set before ever handing them to
 * `createRegistry` — an explicit "published wins" precedence rather than
 * one that happens to fall out of array-spread order.
 */
export function fullCatalogRegistry(
  extraDefinitions: readonly CardDefinition[] = [],
): ContentRegistry {
  const content = loadPublishedContent();
  const publishedIds = new Set(content.definitions.map((d) => d.id));
  const unpublishedExtras = extraDefinitions.filter(
    (d) => !publishedIds.has(d.id),
  );
  return createRegistry([...content.definitions, ...unpublishedExtras]);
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
   * allow pending cards. REVIEW FINDING #11 (MINOR, fixed) — this doc
   * comment used to say "`allowPending: false` — the online default",
   * which stopped being true once Phase 2c's server-side pending-card
   * verification shipped: `apps/match`'s `ONLINE_FORMAT` sets
   * `allowPending: true` (a verified pending card IS playable online now
   * — see that file's own doc comment). `allowPending: false` is still a
   * real, supported format option (e.g. a hypothetical future ranked
   * format), just no longer what "online" itself uses. */
  pendingExcludedCount: number;
  /** Review finding #3 (MAJOR, new field): how many owned instances were
   * excluded because they're a `NO_METADATA` pending instance (a rich
   * collection's on-chain-tokenURI-fallback token with no vendor-
   * resolvable design identity at all — see `@gom/content`'s `instances/
   * resolveInstance.ts` doc comment). Excluded from EVERY format,
   * regardless of `allowPending` — there is no way to verify a claim for
   * a token with no identifiable design, so it is never worth submitting;
   * this count is the caller's visible, honest reason (distinct from
   * `pendingExcludedCount`, which covers a normal, verifiable pending
   * card just excluded by format policy). */
  noMetadataExcludedCount: number;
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

  // Review finding #3 (MAJOR, fixed): a `NO_METADATA` instance (no
  // resolvable vendor design identity at all) is excluded from EVERY
  // format unconditionally, before the `allowPending` branch even runs —
  // there is no server-derivable `CardDefinition` to verify it against
  // (`apps/match`'s `resolvePendingCards` can only ever reject it as
  // `NO_METADATA_CARD`), so submitting it is never worth attempting. The
  // exclusion is counted separately (`noMetadataExcludedCount`) so a
  // caller/UI can show an honest, specific reason instead of the card
  // silently vanishing.
  const withoutNoMetadata = collection.instances.filter(
    (instance) => instance.pendingReason !== "NO_METADATA",
  );
  const noMetadataExcludedCount =
    collection.instances.length - withoutNoMetadata.length;

  const eligibleInstances = allowPending
    ? withoutNoMetadata
    : withoutNoMetadata.filter((instance) => instance.pending !== true);
  const pendingExcludedCount =
    withoutNoMetadata.length - eligibleInstances.length;

  // Seeded shuffle BEFORE slot/cap assignment: which of a wallet's owned
  // instances end up in a truncated deck (more than `rules.deckSize`
  // eligible) is reproducible-but-varied, not just "whichever the API
  // happened to list first" every time.
  const shuffled = fisherYates([...eligibleInstances], createRng(seed, 0));

  // Review finding #3 (MAJOR, fixed): each accepted slot carries its OWN
  // instance's token reference directly, rather than being looked up
  // afterward from a `Map` keyed by (shared) `definitionId`. The old
  // by-id map broke the moment two owned instances legitimately shared
  // one pending id (the ORIGINAL, most severe case: every `NO_METADATA`
  // instance in a collection collapsed onto the SAME sentinel id and
  // overwrote each other's token reference; more subtly, two genuine
  // pending copies of the identical rich design — a wallet holding 2
  // copies of a not-yet-published Legendary — would collide too) — the
  // second slot would silently submit the FIRST slot's token reference
  // twice while losing the real one. Tracking the ref per-slot (`keyed
  // by contract+tokenId` in spirit: every slot's `ref`, when present, IS
  // that instance's own `{contractAddress, tokenId}`) makes this
  // structurally impossible regardless of id collisions.
  interface OwnedSlot {
    id: string;
    ref?: { contractAddress: string; tokenId: string };
  }

  const copyCounts = new Map<string, number>();
  const ownedSlots: OwnedSlot[] = [];
  for (const instance of shuffled) {
    const id = instance.definitionId;
    const ref = instance.pending
      ? { contractAddress: instance.contractAddress, tokenId: instance.tokenId }
      : undefined;
    if (isGenericDefinitionId(id)) {
      ownedSlots.push({ id, ref });
      continue;
    }
    const definition = registry.get(id);
    const cap =
      definition?.rarity === "Legendary" || definition?.rarity === "Mythic"
        ? 1
        : 2;
    const count = copyCounts.get(id) ?? 0;
    if (count < cap) {
      ownedSlots.push({ id, ref });
      copyCounts.set(id, count + 1);
    }
    // Else: this specific NFT can't add a legal extra copy of `id` to
    // THIS deck — it simply isn't included, same as a deck builder UI
    // graying out a card once its cap is reached.
  }

  const truncated = ownedSlots.length > rules.deckSize;
  const capped = truncated ? ownedSlots.slice(0, rules.deckSize) : ownedSlots;

  const cappedIds = capped.map((slot) => slot.id);
  const starterFillerStart = cappedIds.length;
  const idDeck = fillWithStarterCards(cappedIds, rules.deckSize, starterPool());
  const starterFillerCount = idDeck.length - starterFillerStart;

  const validation = validateDeckAgainstFormat(idDeck, registry, format, rules);

  // `fillWithStarterCards` preserves `cappedIds` unchanged as the deck's
  // first `capped.length` entries and only ever APPENDS filler ids after
  // — so positional zipping against `capped` for exactly that prefix is
  // safe; every index beyond it is a starter filler (never a `ref`).
  const deck: DeckEntry[] = idDeck.map((id, index) => {
    const slot = index < capped.length ? capped[index] : undefined;
    return slot?.ref ? { definitionId: id, ...slot.ref } : id;
  });

  return {
    registry,
    deck,
    info: {
      ownedCount: capped.length,
      pendingExcludedCount,
      noMetadataExcludedCount,
      starterFillerCount,
      truncated,
      validation,
    },
  };
}

export { isStarterDefinitionId };
export type { DeckFormat, FormatValidationResult };
