import { z } from "zod";
import type {
  CardDefinition as EngineCardDefinition,
  CardEffectBinding,
  CardType,
  EffectPrimitive,
  Keyword,
  Rarity,
  TargetSelector,
  TargetSelectorSide,
  Trigger,
} from "@gom/engine";

/**
 * Runtime validation for `packages/content`'s two content-layer shapes,
 * per `docs/adr`/the plan's "Content layer" section:
 *
 *   `CardDefinition` — what a design IS (immutable per content version).
 *   Every schema below is annotated `z.ZodType<EngineType>` (not left to
 *   infer its own shape) so a compile error here means "this schema no
 *   longer matches `@gom/engine`'s type", not a silent drift — the schema
 *   IS the mirror, checked by the type system on every build, and
 *   `CardDefinitionSchema.parse(...)` is therefore guaranteed (by tsc, not
 *   just by convention) to produce a value assignable to the engine's own
 *   `CardDefinition`.
 *
 *   `CardInstance` — a specific NFT (contract+tokenId+wear/foil/instance
 *   art). Distinct from — and NOT to be confused with — `@gom/engine`'s
 *   own exported `CardInstance` (a live copy of a card inside one match's
 *   `MatchState`). The two intentionally share a name per the plan's own
 *   "three layers" vocabulary; nothing in this package re-exports the
 *   engine's `CardInstance`, so there is no collision within
 *   `@gom/content`'s own barrel, but a consumer importing both packages'
 *   wildcard exports together must alias one on import.
 */

export const RaritySchema: z.ZodType<Rarity> = z.enum([
  "Common",
  "Rare",
  "Epic",
  "Legendary",
  "Mythic",
]);

export const KeywordSchema: z.ZodType<Keyword> = z.enum([
  "Taunt",
  "Charge",
  "DivineShield",
  "Windfury",
]);

export const CardTypeSchema: z.ZodType<CardType> = z.enum([
  "Creature",
  "Spell",
  "Artifact",
]);

const TargetSelectorSideSchema: z.ZodType<TargetSelectorSide> = z.enum([
  "self",
  "opponent",
]);

export const TargetSelectorSchema: z.ZodType<TargetSelector> =
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("self") }),
    z.object({ kind: z.literal("chosen") }),
    z.object({
      kind: z.literal("allMinions"),
      side: TargetSelectorSideSchema,
    }),
    z.object({ kind: z.literal("randomEnemyMinion") }),
    z.object({ kind: z.literal("heroSelf") }),
    z.object({ kind: z.literal("heroOpponent") }),
  ]);

export const TriggerSchema: z.ZodType<Trigger> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("battlecry") }),
  z.object({ kind: z.literal("deathrattle") }),
  z.object({ kind: z.literal("turnStart"), side: TargetSelectorSideSchema }),
  z.object({ kind: z.literal("turnEnd"), side: TargetSelectorSideSchema }),
  z.object({ kind: z.literal("aura") }),
]);

/**
 * Recursive (via `sequence`), so it must be `z.lazy(...)`. Typed against
 * the engine's own `EffectPrimitive` union rather than left to infer —
 * every v1 lexicon/bank entry `packages/content` ever generates is
 * validated at build time against exactly this vocabulary, per the plan's
 * "Vocabulary (binding)" rule.
 */
export const EffectPrimitiveSchema: z.ZodType<EffectPrimitive> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("dealDamage"),
      selector: TargetSelectorSchema,
      amount: z.number(),
    }),
    z.object({
      kind: z.literal("heal"),
      selector: TargetSelectorSchema,
      amount: z.number(),
    }),
    z.object({
      kind: z.literal("buff"),
      selector: TargetSelectorSchema,
      attack: z.number(),
      health: z.number(),
    }),
    z.object({
      kind: z.literal("draw"),
      side: TargetSelectorSideSchema,
      amount: z.number(),
    }),
    z.object({
      kind: z.literal("summon"),
      side: TargetSelectorSideSchema,
      definitionId: z.string(),
      count: z.number(),
    }),
    z.object({ kind: z.literal("destroy"), selector: TargetSelectorSchema }),
    z.object({ kind: z.literal("silence"), selector: TargetSelectorSchema }),
    z.object({ kind: z.literal("freeze"), selector: TargetSelectorSchema }),
    z.object({
      kind: z.literal("grantKeyword"),
      selector: TargetSelectorSchema,
      keyword: KeywordSchema,
    }),
    z.object({
      kind: z.literal("sequence"),
      effects: z.array(EffectPrimitiveSchema),
    }),
  ]),
);

export const CardEffectBindingSchema: z.ZodType<CardEffectBinding> = z.object({
  trigger: TriggerSchema,
  effect: EffectPrimitiveSchema,
});

export const CardDefinitionSchema: z.ZodType<EngineCardDefinition> = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: CardTypeSchema,
  manaCost: z.number().int().nonnegative(),
  attack: z.number().int().nonnegative().optional(),
  health: z.number().int().nonnegative().optional(),
  durability: z.number().int().nonnegative().optional(),
  keywords: z.array(KeywordSchema),
  effects: z.array(CardEffectBindingSchema),
  rarity: RaritySchema,
  metadata: z.object({
    image: z.string().min(1),
    ticker: z.string(),
  }),
});

/** Throwing parse — the shape every `packages/content` build/ingest step
 * wants (fail loudly on a malformed definition, never publish it). */
export function parseCardDefinition(data: unknown): EngineCardDefinition {
  return CardDefinitionSchema.parse(data);
}

/**
 * A specific NFT: contract + tokenId + the content version its
 * `definitionId` was classified under, plus cosmetic-only wear/foil and
 * (per the plan) the NFT's own preserved art. Robinhood/Base mainnet only
 * for now — `chainId` is pinned to the literal `8453` on purpose; a second
 * chain is a schema change, not a runtime branch.
 */
export const CardInstanceSchema = z.object({
  contractAddress: z.string().min(1),
  chainId: z.literal(8453),
  tokenId: z.string().min(1),
  definitionId: z.string().min(1),
  contentVersion: z.string().min(1),
  /** Cosmetic only (per the plan's classifier step 8) — free-form so this
   * schema doesn't have to guess whether a given collection reports wear
   * as a percentage, a tier string, or something else. */
  wear: z.string().optional(),
  foil: z.boolean().optional(),
  instanceArt: z
    .object({
      image: z.string().min(1),
      name: z.string().min(1),
    })
    .optional(),
});

export type CardInstance = z.infer<typeof CardInstanceSchema>;

export function parseCardInstance(data: unknown): CardInstance {
  return CardInstanceSchema.parse(data);
}
