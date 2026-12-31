import type {
  AttackCommand,
  CardInstanceView,
  Command,
  PlayCardCommand,
  PlayerView,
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

/** A short, player-facing reason a click didn't do what it looked like it
 * should — shaped to pass straight to `rejectionToast.ts`'s
 * `showRejectionToast`. */
export interface ClickRejection {
  code: string;
  message: string;
}

/**
 * `game-board.tsx`'s `handleActivateHandCard` used to `return` silently
 * when `canPlayInstance` said no — a stale/lagged-view click on a card
 * that's no longer playable (mana just spent, board just filled, etc.)
 * disappeared with no feedback at all. Centralizing the DECISION (not
 * just the boolean) here, alongside `canPlayInstance` itself, is what
 * fixes that: the caller always gets an explicit outcome to act on
 * (toast it, or proceed) rather than a bare `boolean` it could keep
 * silently discarding. See N3 in the phase 3 review.
 */
export type HandCardActivationOutcome =
  { kind: "ok" } | ({ kind: "rejected" } & ClickRejection);

/** Short player-facing explanation when a card is affordable on your turn
 * but still unplayable because its chosen target requires a minion and no
 * minion is on either board. Returns `undefined` when the card is playable,
 * it isn't your turn, mana is insufficient, or the card has another reason. */
export function unplayableReasonForCard(
  view: PlayerView,
  card: CardInstanceView,
  canPlay: boolean,
): string | undefined {
  if (canPlay) return undefined;
  if (view.phase !== "main" || view.activePlayerId !== view.you) {
    return undefined;
  }
  if (view.self.mana < card.manaCost) return undefined;
  if (
    card.requiresTarget &&
    card.targetScope === "minion" &&
    view.self.board.length === 0 &&
    view.opponent.board.length === 0
  ) {
    return "Needs a minion on the board.";
  }
  return undefined;
}

export function handCardActivationOutcome(
  legalCommands: Command[],
  instanceId: string,
  view?: PlayerView,
): HandCardActivationOutcome {
  if (canPlayInstance(legalCommands, instanceId)) return { kind: "ok" };
  if (view) {
    const card = view.self.hand.find((c) => c.instanceId === instanceId);
    const reason = card ? unplayableReasonForCard(view, card, false) : undefined;
    if (reason) {
      return {
        kind: "rejected",
        code: "NO_VALID_TARGET",
        message: reason,
      };
    }
  }
  return {
    kind: "rejected",
    code: "NOT_PLAYABLE",
    message: "That card can't be played right now.",
  };
}

/**
 * Same idea as `handCardActivationOutcome` above, for `game-board.tsx`'s
 * `handleHeroClick`. Three outcomes, not two, because a hero click with NO
 * targeting pending is genuinely inert (no command was ever attempted, so
 * there's nothing to reject) — only a hero click WHILE a play/attack is
 * pending, against a hero that isn't a legal target for it, is the actual
 * silent-return bug this fixes. The `"legal"` branch carries the live
 * `targeting` state back (narrowed non-null) so the caller can build the
 * right command without re-deriving or asserting past `TargetingState`'s
 * own `null` case again. See N3 in the phase 3 review.
 */
export type HeroClickOutcome =
  | { kind: "idle" }
  | { kind: "legal"; targeting: Exclude<TargetingState, null> }
  | ({ kind: "rejected" } & ClickRejection);

export function heroClickOutcome(
  legalCommands: Command[],
  targeting: TargetingState,
  target: TargetRef,
  view?: PlayerView,
): HeroClickOutcome {
  if (!targeting) return { kind: "idle" };
  if (isLegalTarget(legalCommands, targeting, target)) {
    return { kind: "legal", targeting };
  }
  if (targeting.kind === "playCard" && target.kind === "hero" && view) {
    const card = view.self.hand.find(
      (c) => c.instanceId === targeting.instanceId,
    );
    if (card?.targetScope === "minion") {
      return {
        kind: "rejected",
        code: "ILLEGAL_TARGET",
        message: "That card can only target a minion.",
      };
    }
  }
  return {
    kind: "rejected",
    code: "ILLEGAL_TARGET",
    message: "That target isn't legal for this action.",
  };
}
