import type { CardDefinition, ContentRegistry, Ruleset } from "@gom/engine";
import { DEFAULT_RULESET } from "@gom/engine";
import {
  validateDeck,
  isGenericDefinitionId,
  type DeckError,
} from "../validateDeck";
import { STARTER_SET } from "../starter";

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
  /**
   * Finding #5's contentVersion enforcement: whether a deck may contain a
   * card whose design is `pending` (not yet present in the pinned content
   * manifest a wallet's instances were resolved against — see
   * `instances/resolveInstance.ts`'s `pending` field and `chain/
   * resolveOwnedInstances.ts`). Defaults to REJECTING pending cards
   * (`undefined`/omitted is treated as `false`) — an online/ranked match
   * server pins one `contentVersion` for the whole match and every seat's
   * deck must resolve against it identically, so a card only locally
   * visible because a wallet's own most-recent mint hasn't been reviewed
   * into a published snapshot yet cannot be allowed in. Solo practice has
   * no such cross-client agreement to keep (`UNRESTRICTED_FORMAT` sets
   * this `true`), so a player can practice with their newest pulls
   * immediately instead of waiting for the next publish.
   */
  allowPending?: boolean;
}

export const UNRESTRICTED_FORMAT: DeckFormat = Object.freeze({
  name: "unrestricted",
  policy: "unrestricted",
  allowPending: true,
});

/**
 * Finding #2 (BLOCKER, verified live): this used to be a regex,
 * `/^(common|rare|epic|legendary|mythic)-/`, matching any id whose first
 * path segment happens to START WITH one of those five words — which
 * isn't unique to `starter.ts`'s own `"<rarity>-<name>"` shape at all. A
 * real generated COLLECTION SLUG can (and does) start with the same
 * words: every one of `mythic-y2kgames`'s 40 real definition ids (e.g.
 * `"mythic-y2kgames/final-fantasy"`) matched this pattern, so
 * `/api/collection` classified all 40 as "starter" and the deck builder
 * hid a real y2k holder's entire collection. Membership in a Set built
 * from the real `STARTER_SET` ids is the only check that can't have this
 * false-positive: a starter id is exactly one of these 41 literal
 * strings, never a prefix match against an unrelated collection slug.
 */
const STARTER_DEFINITION_IDS: ReadonlySet<string> = new Set(
  STARTER_SET.map((d) => d.id),
);

/** Whether `definitionId` is one of `starter.ts`'s own `STARTER_SET` ids
 * — exact membership, not a pattern (see the BLOCKER fix note above). */
export function isStarterDefinitionId(definitionId: string): boolean {
  return STARTER_DEFINITION_IDS.has(definitionId);
}

export type FormatDeckError = DeckError;

export type FormatValidationResult =
  { ok: true } | { ok: false; errors: FormatDeckError[] };

export interface ValidateDeckAgainstFormatOptions {
  /**
   * Definition ids known to be `pending` (absent from the content
   * manifest a wallet's instances were resolved against) — typically
   * `instances.filter(i => i.pending).map(i => i.definitionId)` from a
   * `resolveOwnedInstances` result. Checked against `format.allowPending`
   * (finding #5); omitted entirely means "nothing is known to be
   * pending" (never an error on its own — a caller with no pending
   * information yet is not the same as a caller asserting every id is
   * safe).
   */
  pendingDefinitionIds?: ReadonlySet<string>;
}

/**
 * `validateDeck` plus format-level checks. Structural violations
 * (`validateDeck`'s own errors) and format violations (`BANNED_CARD`,
 * `STARTER_RESTRICTED`, `PENDING_CARD`) are collected together in one
 * pass, same "everything wrong with a deck in one pass" posture
 * `validateDeck` itself documents.
 *
 * REWRITTEN (finding #11): a banned card and a starter-restricted card
 * both used to report `TOO_MANY_COPIES` — the wrong code for either
 * violation, and one that made it impossible for a caller to
 * distinguish "too many copies of a legal card" from "this exact card
 * isn't allowed here at all" without parsing the message string. Each
 * violation now gets its own code.
 */
export function validateDeckAgainstFormat(
  deck: string[],
  registry: ContentRegistry,
  format: DeckFormat = UNRESTRICTED_FORMAT,
  rules: Ruleset = DEFAULT_RULESET,
  options: ValidateDeckAgainstFormatOptions = {},
): FormatValidationResult {
  const base = validateDeck(deck, registry, rules);
  const errors: DeckError[] = base.ok ? [] : [...base.errors];

  const banned = new Set(format.bannedDefinitionIds ?? []);
  const bannedSeen = new Set<string>();
  for (const definitionId of deck) {
    if (banned.has(definitionId) && !bannedSeen.has(definitionId)) {
      bannedSeen.add(definitionId);
      errors.push({
        code: "BANNED_CARD",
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
          code: "STARTER_RESTRICTED",
          message: `"${definitionId}" is a starter card, restricted in format "${format.name}".`,
        });
      }
    }
  }

  if (!format.allowPending && options.pendingDefinitionIds) {
    const pendingSeen = new Set<string>();
    for (const definitionId of deck) {
      if (
        options.pendingDefinitionIds.has(definitionId) &&
        !pendingSeen.has(definitionId)
      ) {
        pendingSeen.add(definitionId);
        errors.push({
          code: "PENDING_CARD",
          message: `"${definitionId}" is pending (not yet in the published content manifest) and format "${format.name}" does not allow pending cards.`,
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
