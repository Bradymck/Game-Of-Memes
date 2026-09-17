import type { Keyword } from "./cards";
import type { PlayerId } from "./state";
import type { TargetRef } from "./commands";

export type MatchEndReason = "hero_death" | "concede" | "timeout";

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

export interface CardDrawnEvent {
  type: "CardDrawn";
  playerId: PlayerId;
  instanceId: string;
  definitionId: string;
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

export interface MatchEndedEvent {
  type: "MatchEnded";
  reason: MatchEndReason;
  winnerId: PlayerId | null;
}

/**
 * Everything the UI is ever allowed to animate. Stage 1 emits:
 * MatchStarted, TurnStarted, CardDrawn, CardBurned, FatigueDamage,
 * CardPlayed, MinionSummoned, AttackDeclared, DamageDealt, MinionDied,
 * MatchEnded. DeathrattleTriggered/BuffApplied/KeywordGranted/Silenced/
 * Frozen/HealApplied are defined now (stage 2 needs the shapes on day one
 * of effect resolution) but nothing in stage 1 constructs them yet.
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
  | MatchEndedEvent;
