import type { CardEffectBinding, CardType, Rarity } from "@gom/engine";
import { hashPick } from "./hash";

/**
 * Step 6's generic effect bank: sparse Spell/Artifact designs draw a
 * non-vanilla effect from a versioned bank keyed `(type, rarity)`, 2-3
 * hash-picked variants, vocabulary-only (`dealDamage`, `heal`, `buff`,
 * `draw`, `destroy`, `silence`, `sequence`, `aura`+`buff`).
 *
 * Every entry below is EXACTLY what the plan specifies for
 * Spell/Common..Mythic. Artifact only specifies Common explicitly
 * ("Artifact/Common: aura buff +0/+1 allMinions self; scale by rarity;
 * Mythic artifact adds turnStart draw 1") — Rare/Epic/Legendary are this
 * package's own reviewed extrapolation of "scale by rarity" (monotonically
 * increasing aura strength), documented per-entry below since they aren't
 * literally spelled out in the plan text.
 *
 * `EFFECT_BANK_VERSION` bumps whenever this table's shape changes in a way
 * that would reclassify already-published cards differently — `verify.ts`
 * records it in `generated/manifest.json` so a future balance pass can
 * tell "the bank changed" apart from "the raw inputs changed".
 */
export const EFFECT_BANK_VERSION = 1;

type BankKey = `${CardType}/${Rarity}`;

const SPELL_BANK: Record<Rarity, CardEffectBinding[][]> = {
  Common: [
    [
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 2 },
      },
    ],
    [
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "draw", side: "self", amount: 1 },
      },
    ],
  ],
  Rare: [
    [
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 3 },
      },
    ],
    [
      {
        trigger: { kind: "battlecry" },
        effect: {
          kind: "buff",
          selector: { kind: "chosen" },
          attack: 1,
          health: 1,
        },
      },
    ],
  ],
  Epic: [
    [
      {
        trigger: { kind: "battlecry" },
        effect: {
          kind: "dealDamage",
          selector: { kind: "allMinions", side: "opponent" },
          amount: 2,
        },
      },
    ],
    [
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "heal", selector: { kind: "heroSelf" }, amount: 6 },
      },
    ],
  ],
  Legendary: [
    [
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "destroy", selector: { kind: "chosen" } },
      },
    ],
  ],
  Mythic: [
    [
      {
        trigger: { kind: "battlecry" },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "dealDamage", selector: { kind: "chosen" }, amount: 4 },
            { kind: "draw", side: "self", amount: 1 },
          ],
        },
      },
    ],
  ],
};

/**
 * Artifact aura strength scaling. Only Common ("+0/+1") and Mythic ("+2/+2
 * plus turnStart(self) draw 1") come straight from the plan text; Rare/
 * Epic/Legendary are a reviewed monotonic extrapolation between those two
 * fixed points, kept modest (artifact auras apply to the WHOLE board every
 * turn, so even "+1/+1" compounds fast) — see this file's header comment.
 */
const ARTIFACT_BANK: Record<Rarity, CardEffectBinding[][]> = {
  Common: [
    [
      {
        trigger: { kind: "aura" },
        effect: {
          kind: "buff",
          selector: { kind: "allMinions", side: "self" },
          attack: 0,
          health: 1,
        },
      },
    ],
  ],
  Rare: [
    [
      {
        trigger: { kind: "aura" },
        effect: {
          kind: "buff",
          selector: { kind: "allMinions", side: "self" },
          attack: 1,
          health: 0,
        },
      },
    ],
    [
      {
        trigger: { kind: "aura" },
        effect: {
          kind: "buff",
          selector: { kind: "allMinions", side: "self" },
          attack: 0,
          health: 1,
        },
      },
    ],
  ],
  Epic: [
    [
      {
        trigger: { kind: "aura" },
        effect: {
          kind: "buff",
          selector: { kind: "allMinions", side: "self" },
          attack: 1,
          health: 1,
        },
      },
    ],
  ],
  Legendary: [
    [
      {
        trigger: { kind: "aura" },
        effect: {
          kind: "buff",
          selector: { kind: "allMinions", side: "self" },
          attack: 1,
          health: 2,
        },
      },
    ],
    [
      {
        trigger: { kind: "aura" },
        effect: {
          kind: "buff",
          selector: { kind: "allMinions", side: "self" },
          attack: 2,
          health: 1,
        },
      },
    ],
  ],
  Mythic: [
    [
      {
        trigger: { kind: "aura" },
        effect: {
          kind: "buff",
          selector: { kind: "allMinions", side: "self" },
          attack: 2,
          health: 2,
        },
      },
      {
        trigger: { kind: "turnStart", side: "self" },
        effect: { kind: "draw", side: "self", amount: 1 },
      },
    ],
  ],
};

const BANK: Partial<Record<BankKey, CardEffectBinding[][]>> = {
  "Spell/Common": SPELL_BANK.Common,
  "Spell/Rare": SPELL_BANK.Rare,
  "Spell/Epic": SPELL_BANK.Epic,
  "Spell/Legendary": SPELL_BANK.Legendary,
  "Spell/Mythic": SPELL_BANK.Mythic,
  "Artifact/Common": ARTIFACT_BANK.Common,
  "Artifact/Rare": ARTIFACT_BANK.Rare,
  "Artifact/Epic": ARTIFACT_BANK.Epic,
  "Artifact/Legendary": ARTIFACT_BANK.Legendary,
  "Artifact/Mythic": ARTIFACT_BANK.Mythic,
};

/**
 * Deterministically picks one variant's effect bindings for a sparse
 * design. `type` must be `"Spell"` or `"Artifact"` (sparse designs never
 * classify as `"Creature"` — see `classify.ts`); a `"Creature"` here is a
 * caller bug, not a data condition to tolerate silently.
 */
export function pickGenericEffects(
  seed: string,
  type: CardType,
  rarity: Rarity,
): CardEffectBinding[] {
  const variants = BANK[`${type}/${rarity}`];
  if (!variants) {
    throw new Error(
      `pickGenericEffects: no generic effect bank entry for ${type}/${rarity}`,
    );
  }
  return hashPick(`${seed}:effect:v${EFFECT_BANK_VERSION}`, variants);
}

type CreatureBattlecryRarity = "Legendary" | "Mythic";

/**
 * Finding #9(b) (MINOR, verified live): a RICH design's effects come only
 * from (a) `lexicon.ts`'s closed trait-value dictionary and (b) an
 * OPTIONAL curated `registry/designs` per-design override (`classify.ts`'s
 * step 7(b)) — 94 of the live catalog's real definitions matched neither
 * and shipped with a completely blank `effects: []`, including
 * Legendary/Mythic cards (a top-rarity card with nothing on it at all).
 * `classify.ts` falls back to THIS bank only for that exact residual gap
 * (rich, `Creature`, rarity Legendary or Mythic, still empty after
 * lexicon + override) — never for Common/Rare/Epic, where shipping
 * vanilla besides the baseline keyword pool is the plan's own reviewed
 * intent, not a gap to fill. Same hash-picked, versioned,
 * engine-vocabulary-only posture as `SPELL_BANK`/`ARTIFACT_BANK` above —
 * `battlecry` (a Creature's own trigger for an on-play effect, same as a
 * Spell's).
 */
const CREATURE_BATTLECRY_BANK: Record<
  CreatureBattlecryRarity,
  CardEffectBinding[][]
> = {
  Legendary: [
    [
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 3 },
      },
    ],
    [
      {
        trigger: { kind: "battlecry" },
        effect: {
          kind: "buff",
          selector: { kind: "self" },
          attack: 2,
          health: 2,
        },
      },
    ],
  ],
  Mythic: [
    [
      {
        trigger: { kind: "battlecry" },
        effect: {
          kind: "sequence",
          effects: [
            { kind: "dealDamage", selector: { kind: "chosen" }, amount: 3 },
            { kind: "draw", side: "self", amount: 1 },
          ],
        },
      },
    ],
    [
      {
        trigger: { kind: "battlecry" },
        effect: { kind: "heal", selector: { kind: "heroSelf" }, amount: 8 },
      },
    ],
  ],
};

/**
 * Deterministically picks one variant's effect bindings for a rich
 * Legendary/Mythic Creature that reached `classify.ts` with no effects at
 * all — see the bank's own doc comment above for exactly when this
 * applies (and, just as importantly, when it deliberately doesn't).
 */
export function pickCreatureBattlecry(
  seed: string,
  rarity: CreatureBattlecryRarity,
): CardEffectBinding[] {
  const variants = CREATURE_BATTLECRY_BANK[rarity];
  return hashPick(`${seed}:creature-effect:v${EFFECT_BANK_VERSION}`, variants);
}
