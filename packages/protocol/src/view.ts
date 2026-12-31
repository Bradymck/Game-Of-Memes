import { z } from "zod";
import type {
  ArtifactView,
  CardInstanceView,
  CardType,
  ChosenTargetScope,
  EffectPrimitiveKind,
  GraveyardCardView,
  MinionView,
  OpponentView,
  Phase,
  PlayerView,
  SelfView,
} from "@gom/engine";
import type { Expect, MutuallyAssignable } from "./typeAssert";

/**
 * Wire schema for `@gom/engine`'s `PlayerView` (`packages/engine/src/
 * view.ts`) — the ONLY match-state shape the server ever sends whole
 * (inside `welcome`/`resync` `ServerMessage`s; see `serverMessage.ts`).
 * Mirrors `view.ts` field-for-field, including every field that file's own
 * doc comments flag as "not in the plan's abbreviated list, added because
 * X" — this schema's job is to match the real exported type exactly, not
 * the plan's shorthand.
 *
 * Same `z.ZodType<EngineType>` + explicit `Expect<MutuallyAssignable<...>>`
 * parity pattern as `command.ts`/`event.ts`.
 */

export const PhaseSchema: z.ZodType<Phase> = z.enum([
  "mulligan",
  "main",
  "gameOver",
]);

export const CardTypeSchema: z.ZodType<CardType> = z.enum([
  "Creature",
  "Spell",
  "Artifact",
]);

export const EffectPrimitiveKindSchema: z.ZodType<EffectPrimitiveKind> = z.enum(
  [
    "dealDamage",
    "heal",
    "buff",
    "draw",
    "summon",
    "destroy",
    "silence",
    "freeze",
    "grantKeyword",
    "sequence",
  ],
);

const KeywordViewSchema = z.enum([
  "Taunt",
  "Charge",
  "DivineShield",
  "Windfury",
]);

export const ChosenTargetScopeSchema: z.ZodType<ChosenTargetScope> = z.enum([
  "any",
  "minion",
  "hero",
]);

export const CardInstanceViewSchema: z.ZodType<CardInstanceView> = z.object({
  instanceId: z.string(),
  definitionId: z.string(),
  canPlay: z.boolean(),
  requiresTarget: z.boolean(),
  targetScope: ChosenTargetScopeSchema.optional(),
  manaCost: z.number().int().nonnegative(),
  type: CardTypeSchema,
  battlecryEffectKind: EffectPrimitiveKindSchema.optional(),
});

export const MinionViewSchema: z.ZodType<MinionView> = z.object({
  instanceId: z.string(),
  definitionId: z.string(),
  ownerId: z.string(),
  attack: z.number(),
  health: z.number(),
  maxHealth: z.number(),
  keywords: z.array(KeywordViewSchema),
  canAttack: z.boolean(),
  attacksRemaining: z.number().int(),
  divineShieldActive: z.boolean(),
  frozen: z.boolean(),
  silenced: z.boolean(),
});

export const ArtifactViewSchema: z.ZodType<ArtifactView> = z.object({
  instanceId: z.string(),
  definitionId: z.string(),
  durabilityRemaining: z.number().int().nullable(),
});

export const GraveyardCardViewSchema: z.ZodType<GraveyardCardView> = z.object({
  instanceId: z.string(),
  definitionId: z.string(),
});

export const SelfViewSchema: z.ZodType<SelfView> = z.object({
  heroHealth: z.number(),
  heroArmor: z.number(),
  mana: z.number().int().nonnegative(),
  maxMana: z.number().int().nonnegative(),
  hand: z.array(CardInstanceViewSchema),
  board: z.array(MinionViewSchema),
  graveyard: z.array(GraveyardCardViewSchema),
  artifact: ArtifactViewSchema.nullable(),
  deckCount: z.number().int().nonnegative(),
  fatigueCounter: z.number().int().nonnegative(),
  hasMulliganed: z.boolean(),
});

export const OpponentViewSchema: z.ZodType<OpponentView> = z.object({
  id: z.string(),
  heroHealth: z.number(),
  heroArmor: z.number(),
  mana: z.number().int().nonnegative(),
  maxMana: z.number().int().nonnegative(),
  handCount: z.number().int().nonnegative(),
  board: z.array(MinionViewSchema),
  graveyard: z.array(GraveyardCardViewSchema),
  artifact: ArtifactViewSchema.nullable(),
  deckCount: z.number().int().nonnegative(),
  fatigueCounter: z.number().int().nonnegative(),
});

export const PlayerViewSchema: z.ZodType<PlayerView> = z.object({
  matchId: z.string(),
  contentVersion: z.string(),
  phase: PhaseSchema,
  turnNumber: z.number().int().positive(),
  activePlayerId: z.string(),
  you: z.string(),
  winnerId: z.string().nullable(),
  self: SelfViewSchema,
  opponent: OpponentViewSchema,
});

// --- Explicit compile-time parity assertions (see typeAssert.ts) ---
type _PlayerViewParity = Expect<
  MutuallyAssignable<z.infer<typeof PlayerViewSchema>, PlayerView>
>;
