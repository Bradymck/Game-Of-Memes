import type { Keyword, Rarity } from "@gom/engine";
import { hashPick } from "./hash";

/**
 * Step 5's baseline keyword pool: "Creatures get a baseline keyword pool
 * by rarity (hash-picked, deterministic ...), so Taunt exists in v1
 * without lexicon coverage. Lexicon adds on top." `"none"` is a real pool
 * member for Common (most Commons are vanilla) — `pickBaselineKeyword`
 * returns `undefined` for it rather than a `Keyword`.
 */
const KEYWORD_POOL_BY_RARITY: Record<Rarity, readonly (Keyword | "none")[]> = {
  Common: ["none", "Taunt"],
  Rare: ["Taunt", "Charge"],
  Epic: ["Taunt", "DivineShield", "Charge"],
  Legendary: ["DivineShield", "Windfury", "Taunt"],
  Mythic: ["DivineShield", "Windfury", "Taunt"],
};

export function pickBaselineKeyword(
  seed: string,
  rarity: Rarity,
): Keyword | undefined {
  const pool = KEYWORD_POOL_BY_RARITY[rarity];
  const picked = hashPick(`${seed}:keyword`, pool);
  return picked === "none" ? undefined : picked;
}
