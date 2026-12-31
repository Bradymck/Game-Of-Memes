import type { CardInstance } from "../types/state";

export function getAttack(card: CardInstance): number {
  return Math.max(0, card.baseAttack + card.permanentAttackBuff);
}

export function getMaxHealth(card: CardInstance): number {
  return card.baseHealth + card.permanentHealthBuff;
}

/** Never stored — always derived, so it can't drift from buffs/damage. */
export function getHealth(card: CardInstance): number {
  return getMaxHealth(card) - card.damageTaken;
}

export function isDead(card: CardInstance): boolean {
  return getHealth(card) <= 0;
}
