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
 *
 * Every member is `.strict()` (finding 14): this is inbound, client-
 * authored data — an unrecognized extra key (e.g. a stray `playerId` on a
 * body that no longer accepts one, or a client trying to smuggle an
 * `aud`/`sub` field through) must fail to parse, not be silently dropped.
 * `Command` includes `Timeout`/`Abort` (`@gom/engine`'s server-only
 * commands — see `types/commands.ts`) for full type parity with the
 * engine's real union; `apps/match`'s `MatchRoom` is what actually refuses
 * a client-sent `Timeout`/`Abort` before it ever reaches `applyCommand`
 * (see that file's `webSocketMessage`) — this schema only describes the
 * wire SHAPE, it doesn't gate who may send what.
 */

export const TargetRefSchema: z.ZodType<TargetRef> = z.discriminatedUnion(
  "kind",
  [
    z.object({ kind: z.literal("hero"), playerId: z.string() }).strict(),
    z.object({ kind: z.literal("minion"), instanceId: z.string() }).strict(),
  ],
);

const MulliganCommandSchema = z
  .object({
    type: z.literal("Mulligan"),
    playerId: z.string(),
    keepInstanceIds: z.array(z.string()),
  })
  .strict();

const PlayCardCommandSchema = z
  .object({
    type: z.literal("PlayCard"),
    playerId: z.string(),
    instanceId: z.string(),
    target: TargetRefSchema.optional(),
    boardIndex: z.number().int().nonnegative().optional(),
  })
  .strict();

const AttackCommandSchema = z
  .object({
    type: z.literal("Attack"),
    playerId: z.string(),
    attackerInstanceId: z.string(),
    target: TargetRefSchema,
  })
  .strict();

const EndTurnCommandSchema = z
  .object({
    type: z.literal("EndTurn"),
    playerId: z.string(),
  })
  .strict();

const ConcedeCommandSchema = z
  .object({
    type: z.literal("Concede"),
    playerId: z.string(),
  })
  .strict();

const TimeoutCommandSchema = z
  .object({
    type: z.literal("Timeout"),
    playerId: z.string(),
  })
  .strict();

const AbortCommandSchema = z
  .object({
    type: z.literal("Abort"),
  })
  .strict();

export const CommandSchema: z.ZodType<Command> = z.discriminatedUnion("type", [
  MulliganCommandSchema,
  PlayCardCommandSchema,
  AttackCommandSchema,
  EndTurnCommandSchema,
  ConcedeCommandSchema,
  TimeoutCommandSchema,
  AbortCommandSchema,
]);

// --- Explicit compile-time parity assertions (see typeAssert.ts) ---
type _CommandParity = Expect<
  MutuallyAssignable<z.infer<typeof CommandSchema>, Command>
>;
type _TargetRefParity = Expect<
  MutuallyAssignable<z.infer<typeof TargetRefSchema>, TargetRef>
>;
