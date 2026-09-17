import { z } from "zod";
import type { Command, TargetRef } from "@gom/engine";
import type { Expect, MutuallyAssignable } from "./typeAssert";

/**
 * Wire schema for `@gom/engine`'s `Command` union
 * (`packages/engine/src/types/commands.ts`). The engine's TS types remain
 * the engine's — this file never redeclares them, only mirrors their
 * shape as a zod schema so `ClientMessageSchema` (see `clientMessage.ts`)
 * has something to `.parse()` an incoming WebSocket frame's `command`
 * field against before it ever reaches `applyCommand`.
 *
 * Every schema below is annotated `z.ZodType<EngineType>`, same pattern as
 * `packages/content/src/schema.ts` — a schema shape that doesn't
 * structurally match its annotated engine type fails `tsc`, not a runtime
 * test. See `typeAssert.ts` for the additional explicit two-way
 * `Expect<MutuallyAssignable<...>>` checks at the bottom of this file.
 */

export const TargetRefSchema: z.ZodType<TargetRef> = z.discriminatedUnion(
  "kind",
  [
    z.object({ kind: z.literal("hero"), playerId: z.string() }),
    z.object({ kind: z.literal("minion"), instanceId: z.string() }),
  ],
);

const MulliganCommandSchema = z.object({
  type: z.literal("Mulligan"),
  playerId: z.string(),
  keepInstanceIds: z.array(z.string()),
});

const PlayCardCommandSchema = z.object({
  type: z.literal("PlayCard"),
  playerId: z.string(),
  instanceId: z.string(),
  target: TargetRefSchema.optional(),
  boardIndex: z.number().int().nonnegative().optional(),
});

const AttackCommandSchema = z.object({
  type: z.literal("Attack"),
  playerId: z.string(),
  attackerInstanceId: z.string(),
  target: TargetRefSchema,
});

const EndTurnCommandSchema = z.object({
  type: z.literal("EndTurn"),
  playerId: z.string(),
});

const ConcedeCommandSchema = z.object({
  type: z.literal("Concede"),
  playerId: z.string(),
});

export const CommandSchema: z.ZodType<Command> = z.discriminatedUnion("type", [
  MulliganCommandSchema,
  PlayCardCommandSchema,
  AttackCommandSchema,
  EndTurnCommandSchema,
  ConcedeCommandSchema,
]);

// --- Explicit compile-time parity assertions (see typeAssert.ts) ---
type _CommandParity = Expect<
  MutuallyAssignable<z.infer<typeof CommandSchema>, Command>
>;
type _TargetRefParity = Expect<
  MutuallyAssignable<z.infer<typeof TargetRefSchema>, TargetRef>
>;
