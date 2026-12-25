import { z } from "zod";
import type { Keyword, MatchEndReason, MatchEvent } from "@gom/engine";
import { TargetRefSchema } from "./command";
import type { Expect, MutuallyAssignable } from "./typeAssert";

/**
 * Wire schema for `@gom/engine`'s `MatchEvent` union
 * (`packages/engine/src/types/events.ts`). This is what `MatchRoom`
 * (`apps/match`) actually puts on the wire inside `events`/`resync`
 * `ServerMessage`s — always the output of `projectEvents()`, never the
 * raw `applyCommand`/`createMatch` result (see `projectEvents.ts`'s own
 * redaction-table doc comment in the engine package).
 *
 * Same `z.ZodType<EngineType>` + explicit `Expect<MutuallyAssignable<...>>`
 * parity pattern as `command.ts` — see that file's doc comment for why
 * both exist together.
 */

export const KeywordSchema: z.ZodType<Keyword> = z.enum([
  "Taunt",
  "Charge",
  "DivineShield",
  "Windfury",
]);

export const MatchEndReasonSchema: z.ZodType<MatchEndReason> = z.enum([
  "hero_death",
  "concede",
  "timeout",
  "aborted",
]);

const MatchStartedEventSchema = z.object({
  type: z.literal("MatchStarted"),
  matchId: z.string(),
  playerIds: z.array(z.string()),
  firstPlayerId: z.string(),
});

const TurnStartedEventSchema = z.object({
  type: z.literal("TurnStarted"),
  playerId: z.string(),
  turnNumber: z.number().int(),
});

const CardDrawnEventSchema = z.object({
  type: z.literal("CardDrawn"),
  playerId: z.string(),
  instanceId: z.string().optional(),
  definitionId: z.string().optional(),
  hidden: z.literal(true).optional(),
});

const CardBurnedEventSchema = z.object({
  type: z.literal("CardBurned"),
  playerId: z.string(),
  instanceId: z.string(),
  definitionId: z.string(),
});

const FatigueDamageEventSchema = z.object({
  type: z.literal("FatigueDamage"),
  playerId: z.string(),
  amount: z.number(),
  fatigueCounter: z.number(),
});

const CardPlayedEventSchema = z.object({
  type: z.literal("CardPlayed"),
  playerId: z.string(),
  instanceId: z.string(),
  definitionId: z.string(),
});

const MinionSummonedEventSchema = z.object({
  type: z.literal("MinionSummoned"),
  playerId: z.string(),
  instanceId: z.string(),
  definitionId: z.string(),
  boardIndex: z.number().int().nonnegative(),
});

const AttackDeclaredEventSchema = z.object({
  type: z.literal("AttackDeclared"),
  playerId: z.string(),
  attackerInstanceId: z.string(),
  target: TargetRefSchema,
});

const DamageDealtEventSchema = z.object({
  type: z.literal("DamageDealt"),
  sourceInstanceId: z.string().nullable(),
  targetInstanceId: z.string().nullable(),
  targetPlayerId: z.string().nullable(),
  amount: z.number(),
  absorbedByDivineShield: z.boolean().optional(),
});

const HealAppliedEventSchema = z.object({
  type: z.literal("HealApplied"),
  targetInstanceId: z.string().nullable(),
  targetPlayerId: z.string().nullable(),
  amount: z.number(),
});

const MinionDiedEventSchema = z.object({
  type: z.literal("MinionDied"),
  playerId: z.string(),
  instanceId: z.string(),
  definitionId: z.string(),
});

const DeathrattleTriggeredEventSchema = z.object({
  type: z.literal("DeathrattleTriggered"),
  instanceId: z.string(),
  definitionId: z.string(),
});

const BuffAppliedEventSchema = z.object({
  type: z.literal("BuffApplied"),
  instanceId: z.string(),
  attackDelta: z.number(),
  healthDelta: z.number(),
});

const KeywordGrantedEventSchema = z.object({
  type: z.literal("KeywordGranted"),
  instanceId: z.string(),
  keyword: KeywordSchema,
});

const SilencedEventSchema = z.object({
  type: z.literal("Silenced"),
  instanceId: z.string(),
});

const FrozenEventSchema = z.object({
  type: z.literal("Frozen"),
  instanceId: z.string(),
});

const ArtifactDestroyedEventSchema = z.object({
  type: z.literal("ArtifactDestroyed"),
  playerId: z.string(),
  instanceId: z.string(),
  definitionId: z.string(),
});

const MatchEndedEventSchema = z.object({
  type: z.literal("MatchEnded"),
  reason: MatchEndReasonSchema,
  winnerId: z.string().nullable(),
});

export const MatchEventSchema: z.ZodType<MatchEvent> = z.discriminatedUnion(
  "type",
  [
    MatchStartedEventSchema,
    TurnStartedEventSchema,
    CardDrawnEventSchema,
    CardBurnedEventSchema,
    FatigueDamageEventSchema,
    CardPlayedEventSchema,
    MinionSummonedEventSchema,
    AttackDeclaredEventSchema,
    DamageDealtEventSchema,
    HealAppliedEventSchema,
    MinionDiedEventSchema,
    DeathrattleTriggeredEventSchema,
    BuffAppliedEventSchema,
    KeywordGrantedEventSchema,
    SilencedEventSchema,
    FrozenEventSchema,
    ArtifactDestroyedEventSchema,
    MatchEndedEventSchema,
  ],
);

// --- Explicit compile-time parity assertions (see typeAssert.ts) ---
type _MatchEventParity = Expect<
  MutuallyAssignable<z.infer<typeof MatchEventSchema>, MatchEvent>
>;
type _KeywordParity = Expect<
  MutuallyAssignable<z.infer<typeof KeywordSchema>, Keyword>
>;
type _MatchEndReasonParity = Expect<
  MutuallyAssignable<z.infer<typeof MatchEndReasonSchema>, MatchEndReason>
>;
