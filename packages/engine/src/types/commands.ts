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

export type Command =
  | MulliganCommand
  | PlayCardCommand
  | AttackCommand
  | EndTurnCommand
  | ConcedeCommand;
