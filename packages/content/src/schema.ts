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
 * per `docs/adr`/the plan's "Content layer" section.
 *
 *   `CardDefinition` — what a design IS (immutable per content version).
 *   Every schema below is left to infer its OWN shape from its `z.enum`/
 *   `z.object` calls (deliberately NOT annotated `z.ZodType<EngineType>` —
 *   see why below) and is instead checked bidirectionally against the
 *   engine's real type further down this file (`Exactly<...>`/
 *   `AssertExact<...>`), so a compile error there means "this schema no
 *   longer matches `@gom/engine`'s type" for real, not just in a comment.
 *
 *   AN EARLIER VERSION of this file annotated every schema
 *   `z.ZodType<EngineType>` and claimed that made it a "type-checked
 *   mirror" — false. `z.ZodType<T>`'s output parameter is checked
 *   COVARIANTLY at the assignment (a narrower/subset output is still
 *   assignable to the wider `T`), so e.g. `RaritySchema: z.ZodType<Rarity>
 *   = z.enum([...4 of 5 members])` compiled cleanly with a member
 *   silently missing. Worse, that explicit annotation makes
 *   `z.infer<typeof RaritySchema>` report back the ANNOTATED type
 *   (`Rarity`) unconditionally, regardless of what the schema actually
 *   validates — so even a bidirectional `Exactly<Rarity,
 *   z.infer<typeof RaritySchema>>` check would have been a tautology
 *   against an annotated schema, never able to fail. Removing the
 *   annotation and letting each schema's own `z.infer` reflect its REAL,
 *   literal contents is what makes the `Exactly<...>` checks below able to
 *   fail at all — confirmed by temporarily deleting an enum member locally
 *   and watching `tsc` break, then restoring it.
 *
 *   `EffectPrimitiveSchema` is the one exception that MUST stay annotated
 *   `z.ZodType<EffectPrimitive>`: it is recursive (via `sequence`), and
 *   TypeScript cannot infer a `z.lazy(...)`'s type from a callback that
 *   references the very variable being declared without one. Its own
 *   bidirectional check is done differently for exactly this reason — see
 *   `EFFECT_PRIMITIVE_VARIANTS` and `_EffectPrimitiveKindsAreExact` below.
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

export const RaritySchema = z.enum([
  "Common",
  "Rare",
  "Epic",
  "Legendary",
  "Mythic",
]);

export const KeywordSchema = z.enum([
  "Taunt",
  "Charge",
  "DivineShield",
  "Windfury",
]);

export const CardTypeSchema = z.enum(["Creature", "Spell", "Artifact"]);

const TargetSelectorSideSchema = z.enum(["self", "opponent"]);

export const TargetSelectorSchema = z.discriminatedUnion("kind", [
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

export const TriggerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("battlecry") }),
  z.object({ kind: z.literal("deathrattle") }),
  z.object({ kind: z.literal("turnStart"), side: TargetSelectorSideSchema }),
  z.object({ kind: z.literal("turnEnd"), side: TargetSelectorSideSchema }),
  z.object({ kind: z.literal("aura") }),
]);

/**
 * Every NON-recursive `EffectPrimitive` variant's own object schema, kept
 * as a standalone array (rather than inlined straight into the
 * `z.discriminatedUnion` call below) specifically so
 * `_EffectPrimitiveKindsAreExact` further down can read each variant's
 * real, un-annotated `kind` literal directly — `EffectPrimitiveSchema`
 * itself can't be used for that check; see the file-level doc comment.
 * `sequence` (the one recursive variant) is deliberately NOT in this array
 * and is added separately in `EffectPrimitiveSchema` below.
 */
const EFFECT_PRIMITIVE_VARIANTS = [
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
] as const;

/**
 * Recursive (via `sequence`), so it must be `z.lazy(...)` with an explicit
 * type annotation — see the file-level doc comment on why this one schema
 * can't be left to infer naturally the way every other one here now is,
 * and why its own exactness check (`_EffectPrimitiveKindsAreExact` below)
 * is done against `EFFECT_PRIMITIVE_VARIANTS` instead of against this
 * binding. Typed against the engine's own `EffectPrimitive` union so every
 * v1 lexicon/bank entry `packages/content` ever generates is validated at
 * build time against exactly this vocabulary, per the plan's "Vocabulary
 * (binding)" rule.
 */
export const EffectPrimitiveSchema: z.ZodType<EffectPrimitive> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    ...EFFECT_PRIMITIVE_VARIANTS,
    z.object({
      kind: z.literal("sequence"),
      effects: z.array(EffectPrimitiveSchema),
    }),
  ]),
);

export const CardEffectBindingSchema = z.object({
  trigger: TriggerSchema,
  effect: EffectPrimitiveSchema,
});

export const CardDefinitionSchema = z.object({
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

/**
 * BIDIRECTIONAL type-level assertions that each schema's inferred output
 * is EXACTLY (not just "assignable to") its corresponding `@gom/engine`
 * type. See the file-level doc comment above for the full story: a plain
 * `z.ZodType<T>` annotation only checks the schema's output is assignable
 * TO `T` (covariant — a subset union still qualifies), AND poisons
 * `z.infer<typeof theSchema>` into reporting the annotation itself back
 * regardless of the schema's real contents, which is why every schema
 * above except the necessarily-recursive `EffectPrimitiveSchema` no longer
 * carries one. Deleting an enum member from any checked schema now fails
 * `tsc` — verified by temporarily removing one locally and confirming the
 * build breaks, then restoring it.
 *
 * `Exactly<A, B>` wraps both sides in a one-tuple (`[A] extends [B]`)
 * specifically to prevent TypeScript's conditional-type distribution over
 * union types — without it, `Exactly<Rarity, X>` would distribute into
 * `Exactly<"Common", X> | Exactly<"Rare", X> | ...` per union member
 * instead of comparing the two FULL unions against each other, silently
 * defeating the whole point of this check for every union type here.
 */
type Exactly<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/** Assigning a `false` (or non-`true`) result to a `true`-typed const is a
 * compile error — that IS the assertion. Named per schema so a failure
 * points straight at which mirror drifted. */
type AssertExact<T extends true> = T;

type _RaritySchemaIsExact = AssertExact<
  Exactly<Rarity, z.infer<typeof RaritySchema>>
>;
type _KeywordSchemaIsExact = AssertExact<
  Exactly<Keyword, z.infer<typeof KeywordSchema>>
>;
type _CardTypeSchemaIsExact = AssertExact<
  Exactly<CardType, z.infer<typeof CardTypeSchema>>
>;
type _TriggerSchemaIsExact = AssertExact<
  Exactly<Trigger, z.infer<typeof TriggerSchema>>
>;
/** Not in the finding's explicit list, but un-annotating it (above) cost
 * nothing extra and left it just as checkable — `TargetSelectorSchema`
 * feeds both `EFFECT_PRIMITIVE_VARIANTS` and `TriggerSchema`'s `side`
 * field, so verifying it directly here catches a drift right at its
 * source instead of only however it happens to surface downstream. */
type _TargetSelectorSchemaIsExact = AssertExact<
  Exactly<TargetSelector, z.infer<typeof TargetSelectorSchema>>
>;
type _TargetSelectorSideSchemaIsExact = AssertExact<
  Exactly<TargetSelectorSide, z.infer<typeof TargetSelectorSideSchema>>
>;
/**
 * `EffectPrimitiveSchema` itself CANNOT be checked this way (it must stay
 * `z.ZodType<EffectPrimitive>`-annotated for the recursion to type-check
 * at all, which — per the file-level doc comment — makes its own
 * `z.infer` a tautology). Checked instead against
 * `EFFECT_PRIMITIVE_VARIANTS`, the un-annotated array of every NON-
 * recursive variant's real schema, unioned with the one recursive
 * variant's literal kind (`"sequence"`, added by hand here since it's the
 * one variant that can't live in that array — see its own comment). A
 * deleted or renamed variant in either the engine union or the schema
 * array breaks this.
 */
type _EffectPrimitiveKindsAreExact = AssertExact<
  Exactly<
    EffectPrimitive["kind"],
    z.infer<(typeof EFFECT_PRIMITIVE_VARIANTS)[number]>["kind"] | "sequence"
  >
>;
type _CardEffectBindingSchemaIsExact = AssertExact<
  Exactly<CardEffectBinding, z.infer<typeof CardEffectBindingSchema>>
>;
type _CardDefinitionSchemaIsExact = AssertExact<
  Exactly<EngineCardDefinition, z.infer<typeof CardDefinitionSchema>>
>;
