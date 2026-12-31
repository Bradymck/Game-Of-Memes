import type { Keyword } from "./cards";
import type { PlayerId } from "./state";
import type { TargetRef } from "./commands";

/**
 * The stage-2 effect system's binding vocabulary. This is what
 * `packages/content` will target when it generates `CardDefinition.effects`
 * from the classifier/lexicon — every field here is data, never code.
 */

export type TargetSelectorSide = "self" | "opponent";

/**
 * Where an effect's targets come from.
 * - `self`: the source card's own board instance (no-op if it isn't
 *   currently on a board — e.g. a deathrattle's source is already in the
 *   graveyard by the time it resolves).
 * - `chosen`: the target the player picked when the command was issued
 *   (`PlayCardCommand.target`). Only meaningful for `battlecry` bindings;
 *   validated as present+legal by `rules/predicates.ts` before the command
 *   is ever accepted, and resolves to no targets (never a crash) if used
 *   anywhere that can't supply one.
 * - `allMinions`: every live minion on the given side, relative to the
 *   effect's controller.
 * - `randomEnemyMinion`: one minion uniformly sampled from the controller's
 *   opponent's board via the match's seeded RNG; no targets if that board is
 *   empty. Never used by `aura` bindings (aura recomputation is a pure read
 *   with no RNG access — see `effects/auras.ts`).
 * - `heroSelf` / `heroOpponent`: the hero belonging to the controller / the
 *   controller's opponent.
 */
export type TargetSelector =
  | { kind: "self" }
  | { kind: "chosen" }
  | { kind: "allMinions"; side: TargetSelectorSide }
  | { kind: "randomEnemyMinion" }
  | { kind: "heroSelf" }
  | { kind: "heroOpponent" };

/**
 * When a binding fires. `side` on `turnStart`/`turnEnd` is relative to the
 * binding's own controller ("self" = this card's controller's turn,
 * "opponent" = this card's controller's opponent's turn) — the engine scans
 * both players' cards on every turn boundary and fires whichever bindings
 * match (see `effects/triggers.ts::collectPhaseTriggeredEffects`).
 * `aura` bindings are never queued; they're read continuously by
 * `effects/auras.ts::getEffectiveStats` and must pair with an `effect.kind
 * === "buff"` (any other primitive on an `aura` binding is inert — see
 * stage-2 report).
 */
export type Trigger =
  | { kind: "battlecry" }
  | { kind: "deathrattle" }
  | { kind: "turnStart"; side: TargetSelectorSide }
  | { kind: "turnEnd"; side: TargetSelectorSide }
  | { kind: "aura" };

/**
 * Effect primitives, tightened from stage 1's placeholder shape into a real
 * discriminated union now that stage 2 evaluates them. `kind` is unchanged
 * from stage 1's `EffectPrimitiveKind` list — only the per-kind fields are
 * new. `draw`/`summon` are player-scoped (no minion/hero target makes
 * sense), so they take `side` directly instead of a `TargetSelector`.
 */
export type EffectPrimitive =
  | {
      readonly kind: "dealDamage";
      readonly selector: TargetSelector;
      readonly amount: number;
    }
  | {
      readonly kind: "heal";
      readonly selector: TargetSelector;
      readonly amount: number;
    }
  | {
      readonly kind: "buff";
      readonly selector: TargetSelector;
      readonly attack: number;
      readonly health: number;
    }
  | {
      readonly kind: "draw";
      readonly side: TargetSelectorSide;
      readonly amount: number;
    }
  | {
      readonly kind: "summon";
      readonly side: TargetSelectorSide;
      readonly definitionId: string;
      readonly count: number;
    }
  | { readonly kind: "destroy"; readonly selector: TargetSelector }
  | { readonly kind: "silence"; readonly selector: TargetSelector }
  | { readonly kind: "freeze"; readonly selector: TargetSelector }
  | {
      readonly kind: "grantKeyword";
      readonly selector: TargetSelector;
      readonly keyword: Keyword;
    }
  | { readonly kind: "sequence"; readonly effects: readonly EffectPrimitive[] };

/** Derived, not hand-written, so it can never drift from the union above. */
export type EffectPrimitiveKind = EffectPrimitive["kind"];

/**
 * Runtime vocabulary arrays — additive exports so a consumer outside this
 * package (`packages/content`'s `pipeline/verifyContent.ts`) can validate
 * generated data against the SAME kind/selector/trigger vocabulary this
 * package's own types define, instead of hand-copying a parallel literal
 * list that can silently drift the moment a variant is added here (this
 * is exactly what happened before this export existed:
 * `verifyContent.ts` maintained its own `KNOWN_EFFECT_KINDS` array by
 * hand, and only ever checked effect kinds — never trigger or selector
 * kinds at all).
 *
 * `AssertExactMembers<Union, Arr>` is a compile-time-only check (never
 * imported, never runs) that fails `tsc` the moment one of the arrays
 * below stops covering every member of its corresponding union type — the
 * one-tuple wrapper (`[Union] extends [...]`) prevents TypeScript from
 * distributing the `extends` check over each union member individually,
 * the same technique `packages/content/src/schema.ts`'s `MutuallyExtends`
 * uses for its own bidirectional schema/type checks. This only checks
 * "does the array cover every union member" (not "does the array contain
 * anything extra") because each array's own element type is already
 * pinned to the union via `satisfies readonly Union[]` below, which
 * separately rules out an extra/misspelled literal.
 */
type AssertExactMembers<Union extends string, Arr extends readonly Union[]> = [
  Union,
] extends [Arr[number]]
  ? true
  : false;

export const EFFECT_KINDS = [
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
] as const satisfies readonly EffectPrimitiveKind[];
const _effectKindsComplete: AssertExactMembers<
  EffectPrimitiveKind,
  typeof EFFECT_KINDS
> = true;

export const TRIGGER_KINDS = [
  "battlecry",
  "deathrattle",
  "turnStart",
  "turnEnd",
  "aura",
] as const satisfies readonly Trigger["kind"][];
const _triggerKindsComplete: AssertExactMembers<
  Trigger["kind"],
  typeof TRIGGER_KINDS
> = true;

export const SELECTOR_KINDS = [
  "self",
  "chosen",
  "allMinions",
  "randomEnemyMinion",
  "heroSelf",
  "heroOpponent",
] as const satisfies readonly TargetSelector["kind"][];
const _selectorKindsComplete: AssertExactMembers<
  TargetSelector["kind"],
  typeof SELECTOR_KINDS
> = true;

export interface CardEffectBinding {
  trigger: Trigger;
  effect: EffectPrimitive;
}

/**
 * One pending effect resolution. `sourceInstanceId` is kept even though the
 * source card may already be dead (deathrattle) or gone (a spell that's
 * already moved to the graveyard) — it's the identity effects like `self`
 * resolve against, and callers use it for event provenance.
 * `chosenTarget` carries a `battlecry`'s command-supplied target through to
 * whichever `chosen` selectors appear inside its effect tree; absent for
 * every other trigger kind.
 */
export interface QueuedEffect {
  effect: EffectPrimitive;
  sourceInstanceId: string;
  controllerId: PlayerId;
  chosenTarget?: TargetRef;
}
