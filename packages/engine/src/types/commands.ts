import type { PlayerId } from "./state";

/** What an Attack or a targeted PlayCard points at. */
export type TargetRef =
  { kind: "hero"; playerId: PlayerId } | { kind: "minion"; instanceId: string };

export interface MulliganCommand {
  type: "Mulligan";
  playerId: PlayerId;
  keepInstanceIds: string[];
}

export interface PlayCardCommand {
  type: "PlayCard";
  playerId: PlayerId;
  instanceId: string;
  target?: TargetRef;
  boardIndex?: number;
}

export interface AttackCommand {
  type: "Attack";
  playerId: PlayerId;
  attackerInstanceId: string;
  target: TargetRef;
}

export interface EndTurnCommand {
  type: "EndTurn";
  playerId: PlayerId;
}

export interface ConcedeCommand {
  type: "Concede";
  playerId: PlayerId;
}

/**
 * Server-only: a voluntary-shaped concede-by-timeout for `playerId`, issued
 * ONLY by `apps/match`'s `MatchRoom` alarm handler after a player misses
 * enough turn deadlines (never legal for a client to send — see
 * `legalCommands` [never generates it], `isLegalFromView` [always rejects
 * it], and `MatchRoom.webSocketMessage` [rejects any client-sent Timeout/
 * Abort before they ever reach `applyCommand`]). Exists so the server no
 * longer has to relabel a real `Concede` event's `reason` after the fact
 * (see the removed `relabelMatchEndedReason` in `MatchRoom.ts`) — the wire
 * event's `reason: "timeout"` is now first-class engine output, produced by
 * the engine transition that actually happened.
 */
export interface TimeoutCommand {
  type: "Timeout";
  playerId: PlayerId;
}

/**
 * Server-only: ends the match with no winner (`reason: "aborted"`), for
 * cases with no single player at fault — e.g. `MatchRoom`'s room-expiry
 * safety net, where blaming "whoever's turn it happened to be" (the
 * previous behavior) is a correctness bug, not just a labeling one. Same
 * client-rejection rules as `TimeoutCommand` above.
 */
export interface AbortCommand {
  type: "Abort";
}

export type Command =
  | MulliganCommand
  | PlayCardCommand
  | AttackCommand
  | EndTurnCommand
  | ConcedeCommand
  | TimeoutCommand
  | AbortCommand;
