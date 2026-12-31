import type { Keyword } from "./cards";
import type { PlayerId } from "./state";
import type { TargetRef } from "./commands";

export type MatchEndReason = "hero_death" | "concede" | "timeout" | "aborted";

export interface MatchStartedEvent {
  type: "MatchStarted";
  matchId: string;
  playerIds: PlayerId[];
  firstPlayerId: PlayerId;
}

export interface TurnStartedEvent {
  type: "TurnStarted";
  playerId: PlayerId;
  turnNumber: number;
}

/**
 * `instanceId`/`definitionId` are optional (rather than a second union
 * member) so a redacted event is still a plain `CardDrawnEvent`, not a
 * different `MatchEvent` variant `MatchEvent` consumers would need to
 * special-case. Every `CardDrawnEvent` the engine itself constructs
 * (`rules/draw.ts`, `rules/mulligan.ts`) always sets both fields and never
 * sets `hidden`. `hidden: true` with both fields absent appears ONLY on the
 * output of `projectEvents()` (stage 3), when it redacts an opponent's draw
 * for a player who must not learn the drawn card's identity — see
 * `projectEvents.ts`'s redaction table.
 */
export interface CardDrawnEvent {
  type: "CardDrawn";
  playerId: PlayerId;
  instanceId?: string;
  definitionId?: string;
  hidden?: true;
}

export interface CardBurnedEvent {
  type: "CardBurned";
  playerId: PlayerId;
  instanceId: string;
  definitionId: string;
}

export interface FatigueDamageEvent {
  type: "FatigueDamage";
  playerId: PlayerId;
  amount: number;
  fatigueCounter: number;
}

export interface CardPlayedEvent {
  type: "CardPlayed";
  playerId: PlayerId;
  instanceId: string;
  definitionId: string;
}

export interface MinionSummonedEvent {
  type: "MinionSummoned";
  playerId: PlayerId;
  instanceId: string;
  definitionId: string;
  boardIndex: number;
}

export interface AttackDeclaredEvent {
  type: "AttackDeclared";
  playerId: PlayerId;
  attackerInstanceId: string;
  target: TargetRef;
}

/** `sourceInstanceId`/`targetInstanceId`/`targetPlayerId` are nullable
 * because stage 1 emits this for both minion and hero damage, and (in the
 * minion case) doesn't track a "source" beyond what `AttackDeclared`
 * already said — kept minimal until stage 2's effect system needs a real
 * source for spell damage. */
export interface DamageDealtEvent {
  type: "DamageDealt";
  sourceInstanceId: string | null;
  targetInstanceId: string | null;
  targetPlayerId: PlayerId | null;
  amount: number;
  absorbedByDivineShield?: boolean;
}

export interface HealAppliedEvent {
  type: "HealApplied";
  targetInstanceId: string | null;
  targetPlayerId: PlayerId | null;
  amount: number;
}

export interface MinionDiedEvent {
  type: "MinionDied";
  playerId: PlayerId;
  instanceId: string;
  definitionId: string;
}

export interface DeathrattleTriggeredEvent {
  type: "DeathrattleTriggered";
  instanceId: string;
  definitionId: string;
}

export interface BuffAppliedEvent {
  type: "BuffApplied";
  instanceId: string;
  attackDelta: number;
  healthDelta: number;
}

export interface KeywordGrantedEvent {
  type: "KeywordGranted";
  instanceId: string;
  keyword: Keyword;
}

export interface SilencedEvent {
  type: "Silenced";
  instanceId: string;
}

export interface FrozenEvent {
  type: "Frozen";
  instanceId: string;
}

/** An Artifact left `PlayerState.artifact` for the graveyard — either its
 * durability hit 0 (via the death sweep) or it was replaced by a newly
 * played Artifact. Distinct from `MinionDied` because an Artifact isn't a
 * board minion and "replaced" isn't really a death. */
export interface ArtifactDestroyedEvent {
  type: "ArtifactDestroyed";
  playerId: PlayerId;
  instanceId: string;
  definitionId: string;
}

export interface MatchEndedEvent {
  type: "MatchEnded";
  reason: MatchEndReason;
  winnerId: PlayerId | null;
}

/**
 * Everything the UI is ever allowed to animate. Stage 2 adds real
 * construction sites for DeathrattleTriggered, BuffApplied, KeywordGranted,
 * Silenced, Frozen, HealApplied (shapes existed since stage 1) plus the new
 * ArtifactDestroyed.
 */
export type MatchEvent =
  | MatchStartedEvent
  | TurnStartedEvent
  | CardDrawnEvent
  | CardBurnedEvent
  | FatigueDamageEvent
  | CardPlayedEvent
  | MinionSummonedEvent
  | AttackDeclaredEvent
  | DamageDealtEvent
  | HealAppliedEvent
  | MinionDiedEvent
  | DeathrattleTriggeredEvent
  | BuffAppliedEvent
  | KeywordGrantedEvent
  | SilencedEvent
  | FrozenEvent
  | ArtifactDestroyedEvent
  | MatchEndedEvent;
