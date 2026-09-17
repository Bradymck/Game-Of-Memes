import type {
  AttackCommand,
  Command,
  PlayCardCommand,
  TargetRef,
} from "@gom/engine";

/**
 * Targeting-mode state machine shared by `game-board.tsx`: either the
 * player is choosing a target for a hand card's battlecry (`playCard`), or
 * for a declared attacker (`attack`), or nothing is pending (`null`).
 */
export type TargetingState =
  | { kind: "playCard"; instanceId: string }
  | { kind: "attack"; attackerInstanceId: string }
  | null;

export function targetsEqual(a: TargetRef, b: TargetRef): boolean {
  if (a.kind === "hero" && b.kind === "hero") return a.playerId === b.playerId;
  if (a.kind === "minion" && b.kind === "minion")
    return a.instanceId === b.instanceId;
  return false;
}

/**
 * Every legal target for the active targeting state, derived from
 * `legalCommands` — a caller-supplied list of currently-legal `Command`s,
 * e.g. `LocalMatch.getLegalCommands()` (the authoritative source a local
 * match already exposes) or `@gom/ai`'s `buildCandidates(view)` for a
 * client that only ever has a `PlayerView` (a real networked match).
 * Deliberately takes the already-computed command list rather than a
 * `PlayerView` + doing its own `buildCandidates` call internally: the
 * caller decides which state (authoritative vs. displayed) the commands
 * came from, and `game-board.tsx` MUST always pass the authoritative one
 * (`useLocalMatch`'s `legalCommands`), never the animation-lagged
 * `view` — see that file's own doc comment on why. This is the ONE place
 * `apps/web` decides "what can this specific pending play/attack legally
 * hit", never re-deriving Taunt/target-existence rules itself.
 */
export function legalTargetsFor(
  legalCommands: Command[],
  state: TargetingState,
): TargetRef[] {
  if (!state) return [];
  if (state.kind === "playCard") {
    return legalCommands
      .filter(
        (c): c is PlayCardCommand =>
          c.type === "PlayCard" &&
          c.instanceId === state.instanceId &&
          !!c.target,
      )
      .map((c) => c.target!);
  }
  return legalCommands
    .filter(
      (c): c is AttackCommand =>
        c.type === "Attack" &&
        c.attackerInstanceId === state.attackerInstanceId,
    )
    .map((c) => c.target);
}

export function isLegalTarget(
  legalCommands: Command[],
  state: TargetingState,
  target: TargetRef,
): boolean {
  return legalTargetsFor(legalCommands, state).some((t) =>
    targetsEqual(t, target),
  );
}

/**
 * Whether `instanceId` has at least one legal `PlayCard` command right now
 * (untargeted, or with some currently-valid target) — from the SAME
 * authoritative `legalCommands` list `game-board.tsx` gates targeting with
 * above, never from a `CardInstanceView.canPlay` flag baked into a
 * possibly animation-lagged `view` (see `useLocalMatch.ts`'s doc comment).
 */
export function canPlayInstance(
  legalCommands: Command[],
  instanceId: string,
): boolean {
  return legalCommands.some(
    (c) => c.type === "PlayCard" && c.instanceId === instanceId,
  );
}

/** Same idea as `canPlayInstance`, for a board minion's ability to attack
 * right now. */
export function canAttackInstance(
  legalCommands: Command[],
  attackerInstanceId: string,
): boolean {
  return legalCommands.some(
    (c) => c.type === "Attack" && c.attackerInstanceId === attackerInstanceId,
  );
}
