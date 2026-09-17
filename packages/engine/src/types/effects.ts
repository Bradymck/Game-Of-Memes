import type { Keyword } from "./cards";

/**
 * Type-only definitions for the stage-2 effect system. Stage 1 needs these
 * shapes to type-check `CardDefinition.effects`, but nothing in stage 1
 * evaluates them — `PlayCard` places a Creature on the board without
 * triggering `battlecry`, and `rules/deaths.ts::sweepDeaths` is the named
 * seam where stage 2 will start enqueuing `deathrattle` bindings.
 */

export type EffectPrimitiveKind =
  | "dealDamage"
  | "heal"
  | "buff"
  | "draw"
  | "summon"
  | "destroy"
  | "silence"
  | "freeze"
  | "grantKeyword"
  | "sequence";

export type TargetSelectorSide = "self" | "opponent";

export type TargetSelector =
  | { kind: "self" }
  | { kind: "chosen" }
  | { kind: "allMinions"; side: TargetSelectorSide }
  | { kind: "randomEnemyMinion" }
  | { kind: "heroSelf" }
  | { kind: "heroOpponent" };

export type Trigger =
  | { kind: "battlecry" }
  | { kind: "deathrattle" }
  | { kind: "turnStart"; side: TargetSelectorSide }
  | { kind: "turnEnd"; side: TargetSelectorSide }
  | { kind: "aura" };

/**
 * Loose placeholder shape — stage 2 will likely tighten this into a
 * discriminated union with per-kind fields (e.g. `dealDamage` needs
 * `amount` + `selector`, `summon` needs a `definitionId`). Stage 1 only
 * needs it to exist so `CardDefinition.effects` type-checks.
 */
export interface EffectPrimitive {
  readonly kind: EffectPrimitiveKind;
  readonly selector?: TargetSelector;
  readonly amount?: number;
  readonly keyword?: Keyword;
  /** Used by "sequence" to chain primitives in order. */
  readonly children?: EffectPrimitive[];
}

export interface CardEffectBinding {
  trigger: Trigger;
  effect: EffectPrimitive;
}
