import type { CardDefinition, ContentRegistry, Ruleset } from "@gom/engine";
import { DEFAULT_RULESET } from "@gom/engine";
import {
  validateDeck,
  isGenericDefinitionId,
  type DeckError,
} from "../validateDeck";

/**
 * Format-level rules layered on top of `validateDeck`'s fixed structural
 * rules (size, unknown ids, copy caps) — per the plan's "Deck rules"
 * section and this stage's own instruction to add "format rules
 * (legalSeasons/banned/policy)". A format is data (never hand-checked
 * per-deck logic scattered across callers), same posture as
 * `@gom/engine`'s `Ruleset`.
 */
export interface DeckFormat {
  name: string;
  /** Content-version "seasons" this format allows a card's definition to
   * have originated from — absent/empty means "no season restriction"
   * (every content version is legal). Stage 2a's generated content is a
   * single `0.1.0` season; this exists for a future format that pins to
   * specific seasons without a `validateDeckAgainstFormat` code change. */
  legalContentVersions?: string[];
  /** Explicitly banned definition ids — per the plan's "balance loop"
   * ("human edits registry/bank -> re-sim -> new content version"), a
   * card can be banned in a format without a new content version if a
   * balance issue needs an immediate response. */
  bannedDefinitionIds?: string[];
  /** `"standard"` blocks starter-set ids from ranked play (per the plan's
   * "Ranked formats may restrict starter cards later"); `"unrestricted"`
   * (the stage 2a/solo default) allows them. No ranked format exists yet
   * — this is the hook stage 2b/5 wires up, not exercised by any of the 7
   * real registry entries today. */
  policy: "unrestricted" | "standard";
}

export const UNRESTRICTED_FORMAT: DeckFormat = Object.freeze({
  name: "unrestricted",
  policy: "unrestricted",
});

const STARTER_ID_PATTERN = /^(common|rare|epic|legendary|mythic)-/;

/** Whether `definitionId` looks like one of `starter.ts`'s own ids
 * (`"common-pup"`, `"legendary-titan"`, ...). Pattern-based rather than an
 * imported list from `starter.ts` to avoid a format-rules module needing
 * to import the entire starter set just to build a lookup Set — every
 * `STARTER_SET` id already follows this exact `"<rarity>-<name>"` shape
 * (`starter.ts`'s own `creature`/`spell`/`artifact` helpers never produce
 * anything else), and it's covered by a test that walks the real
 * `STARTER_SET` and asserts every id matches. */
export function isStarterDefinitionId(definitionId: string): boolean {
  return STARTER_ID_PATTERN.test(definitionId);
}

export type FormatDeckError = DeckError;

export type FormatValidationResult =
  { ok: true } | { ok: false; errors: FormatDeckError[] };

/**
 * `validateDeck` plus format-level checks. Structural violations
 * (`validateDeck`'s own errors) and format violations (`BANNED_CARD`,
 * `STARTER_RESTRICTED`) are collected together in one pass, same
 * "everything wrong with a deck in one pass" posture `validateDeck`
 * itself documents.
 */
export function validateDeckAgainstFormat(
  deck: string[],
  registry: ContentRegistry,
  format: DeckFormat = UNRESTRICTED_FORMAT,
  rules: Ruleset = DEFAULT_RULESET,
): FormatValidationResult {
  const base = validateDeck(deck, registry, rules);
  const errors: DeckError[] = base.ok ? [] : [...base.errors];

  const banned = new Set(format.bannedDefinitionIds ?? []);
  const bannedSeen = new Set<string>();
  for (const definitionId of deck) {
    if (banned.has(definitionId) && !bannedSeen.has(definitionId)) {
      bannedSeen.add(definitionId);
      errors.push({
        code: "TOO_MANY_COPIES",
        message: `"${definitionId}" is banned in format "${format.name}".`,
      });
    }
  }

  if (format.policy === "standard") {
    const starterSeen = new Set<string>();
    for (const definitionId of deck) {
      if (
        isStarterDefinitionId(definitionId) &&
        !starterSeen.has(definitionId)
      ) {
        starterSeen.add(definitionId);
        errors.push({
          code: "TOO_MANY_COPIES",
          message: `"${definitionId}" is a starter card, restricted in format "${format.name}".`,
        });
      }
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true };
}

/**
 * Per the plan's "Starter cards fill any gap" deck rule: given the
 * definitions a wallet actually owns (already expanded to one entry per
 * owned copy — e.g. `resolveOwnedInstances`'s `instances`, mapped to
 * `definitionId`), fills the remaining slots up to `targetSize` from
 * `starterPool` (normally `STARTER_SET`), respecting each starter
 * definition's own copy cap, in `starterPool`'s given order — deterministic
 * (no RNG), so the same wallet + same starter pool always produces the
 * same filled deck.
 *
 * Never removes or reorders `owned` (a caller building a deck-builder UI
 * default wants the wallet's own cards first); truncates `owned` itself
 * only if it already exceeds `targetSize` on its own (a wallet with more
 * than a full deck of eligible cards — starter fill has nothing to add in
 * that case).
 */
export function fillWithStarterCards(
  owned: string[],
  targetSize: number,
  starterPool: readonly CardDefinition[],
): string[] {
  if (owned.length >= targetSize) return owned.slice(0, targetSize);

  const deck = [...owned];
  const copyCounts = new Map<string, number>();
  for (const id of deck) copyCounts.set(id, (copyCounts.get(id) ?? 0) + 1);

  function capFor(definition: CardDefinition): number {
    if (isGenericDefinitionId(definition.id)) return Infinity;
    return definition.rarity === "Legendary" || definition.rarity === "Mythic"
      ? 1
      : 2;
  }

  for (const definition of starterPool) {
    if (deck.length >= targetSize) break;
    const cap = capFor(definition);
    let count = copyCounts.get(definition.id) ?? 0;
    while (count < cap && deck.length < targetSize) {
      deck.push(definition.id);
      count++;
    }
    copyCounts.set(definition.id, count);
  }

  return deck;
}
