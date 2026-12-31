import type { CardDefinition, Keyword } from "../types/cards";
import type { CardInstance } from "../types/state";

/**
 * Consolidated Taunt/Charge/DivineShield/Windfury semantics. Stage 1 inlined
 * pieces of this in `rules/predicates.ts` (Taunt filtering), `rules/turn.ts`
 * (Windfury attack-count refresh) and `engine.ts` (Charge/Windfury/
 * DivineShield at summon time) — those call sites now delegate here.
 */

export function hasKeyword(card: CardInstance, keyword: Keyword): boolean {
  return card.keywords.includes(keyword);
}

/** Attacks a fresh (post-refresh) turn grants a board minion: 0 if frozen,
 * otherwise 2 for Windfury, else 1. Used by `rules/turn.ts::refreshForTurnStart`. */
export function attacksForFreshTurn(card: CardInstance): number {
  if (card.frozen) return 0;
  return hasKeyword(card, "Windfury") ? 2 : 1;
}

/** The `canAttack`/`attacksRemaining` a Creature enters the board with:
 * Charge lets it act immediately (Windfury-aware); otherwise summoning
 * sickness holds until its controller's next turn. Used by `engine.ts`'s
 * PlayCard(Creature) and the `summon` effect primitive. */
export function summonEntryAttackState(def: CardDefinition): {
  canAttack: boolean;
  attacksRemaining: number;
} {
  const hasCharge = def.keywords.includes("Charge");
  if (!hasCharge) return { canAttack: false, attacksRemaining: 0 };
  return {
    canAttack: true,
    attacksRemaining: def.keywords.includes("Windfury") ? 2 : 1,
  };
}

/** Adds `keyword` to `card` (deduped), plus the keyword's side effects:
 * DivineShield arms the shield flag; Charge on a still-SUMMONING-SICK
 * minion lets it act this turn. Never mutates `card`. Returns the same
 * reference if the card already has the keyword and there's nothing else
 * to change.
 *
 * `currentTurn` (`MatchState.turnNumber` at the moment this resolves) is
 * required to tell "still summoning-sick" apart from "already used its
 * attack(s) this turn" — both read `canAttack === false`, but only the
 * first should have Charge refresh its attack state. `card.summonedTurn
 * === currentTurn` is sick (it has never lived through a
 * `refreshForTurnStart` since entering the board); a minion summoned on an
 * earlier turn that has simply attacked already is NOT sick, and granting
 * it Charge again must not hand it a bonus attack. */
export function grantKeyword(
  card: CardInstance,
  keyword: Keyword,
  currentTurn: number,
): CardInstance {
  const alreadyHas = hasKeyword(card, keyword);
  const keywords = alreadyHas ? card.keywords : [...card.keywords, keyword];

  let divineShieldActive = card.divineShieldActive;
  if (keyword === "DivineShield" && !card.divineShieldActive) {
    divineShieldActive = true;
  }

  let canAttack = card.canAttack;
  let attacksRemaining = card.attacksRemaining;
  const isSummoningSick = card.summonedTurn === currentTurn;
  if (keyword === "Charge" && !card.canAttack && isSummoningSick) {
    canAttack = true;
    attacksRemaining = keywords.includes("Windfury") ? 2 : 1;
  }

  if (
    alreadyHas &&
    divineShieldActive === card.divineShieldActive &&
    canAttack === card.canAttack &&
    attacksRemaining === card.attacksRemaining
  ) {
    return card;
  }

  return { ...card, keywords, divineShieldActive, canAttack, attacksRemaining };
}

/** Silence: removes keywords, DivineShield's armed state, and permanent
 * buffs; keeps base stats and damage taken. Marks `silenced` so
 * `effects/triggers.ts` and `effects/auras.ts` stop treating this instance
 * as a source of its definition's battlecry/deathrattle/aura bindings —
 * silence does not stop it from *receiving* auras from other sources.
 *
 * Also clears `frozen` (a silenced character loses ALL of its current
 * conditions, not just its granted keywords) and clamps `attacksRemaining`
 * to at most 1: stripping Windfury here (via `keywords: []`) must not
 * leave a second, now-unearned attack banked from earlier this turn. */
export function silenceCard(card: CardInstance): CardInstance {
  return {
    ...card,
    keywords: [],
    divineShieldActive: false,
    permanentAttackBuff: 0,
    permanentHealthBuff: 0,
    silenced: true,
    frozen: false,
    frozenOnTurn: null,
    attacksRemaining: Math.min(card.attacksRemaining, 1),
  };
}
