import { isLegalFromView } from "@gom/engine";
import type {
  ChosenTargetScope,
  Command,
  PlayerView,
  TargetRef,
} from "@gom/engine";

/**
 * Builds every currently-legal `Command` for `view.you`, from `PlayerView`
 * alone — no `MatchState`, no `ContentRegistry`. This is the AI's equivalent
 * of `packages/engine`'s server-side `legalCommands`, but built entirely
 * from the hidden-info-safe projection a real client/AI would actually
 * have, and every candidate is proven legal via `isLegalFromView` (not a
 * second, driftable re-implementation of any rule) before it's ever
 * returned — a policy can pick blindly from this list and never submit a
 * command the server would reject.
 *
 * Mulligan phase: one canonical "keep everything" `Mulligan` (mirrors
 * `engine.ts::legalCommands`'s own documented choice not to enumerate every
 * keep/redraw subset) plus `Concede`. Main phase: `Concede`, `EndTurn`
 * (only on your turn), every playable hand card (untargeted, or one variant
 * per legal target for a card whose battlecry requires one), and every
 * legal `Attack` for your ready board minions.
 */
export function buildCandidates(view: PlayerView): Command[] {
  const commands: Command[] = [];

  if (view.phase === "mulligan") {
    if (!view.self.hasMulliganed) {
      pushIfLegal(commands, view, {
        type: "Mulligan",
        playerId: view.you,
        keepInstanceIds: view.self.hand.map((c) => c.instanceId),
      });
    }
    pushIfLegal(commands, view, { type: "Concede", playerId: view.you });
    return commands;
  }

  pushIfLegal(commands, view, { type: "Concede", playerId: view.you });

  if (view.phase !== "main" || view.activePlayerId !== view.you) {
    return commands;
  }

  pushIfLegal(commands, view, { type: "EndTurn", playerId: view.you });

  for (const card of view.self.hand) {
    if (!card.canPlay) continue;
    if (!card.requiresTarget) {
      pushIfLegal(commands, view, {
        type: "PlayCard",
        playerId: view.you,
        instanceId: card.instanceId,
      });
      continue;
    }
    for (const target of allTargetsInView(view, card.targetScope ?? "any")) {
      pushIfLegal(commands, view, {
        type: "PlayCard",
        playerId: view.you,
        instanceId: card.instanceId,
        target,
      });
    }
  }

  for (const minion of view.self.board) {
    if (!minion.canAttack) continue;
    const targets: TargetRef[] = [
      { kind: "hero", playerId: view.opponent.id },
      ...view.opponent.board.map((m): TargetRef => ({
        kind: "minion",
        instanceId: m.instanceId,
      })),
    ];
    for (const target of targets) {
      // isLegalFromView's checkAttack (via its shim state) applies the same
      // Taunt restriction `getLegalAttackTargets` would on the server, so an
      // enemy Taunt minion on the board automatically filters out every
      // other candidate target here without this file re-deriving Taunt.
      pushIfLegal(commands, view, {
        type: "Attack",
        playerId: view.you,
        attackerInstanceId: minion.instanceId,
        target,
      });
    }
  }

  return commands;
}

/** Every `TargetRef` a `chosen` selector with `scope` could resolve to, from
 * a view — mirrors the engine's `effects/selectors.ts::allPossibleTargets`,
 * re-expressed over view data. */
function allTargetsInView(
  view: PlayerView,
  scope: ChosenTargetScope = "any",
): TargetRef[] {
  const targets: TargetRef[] = [];
  if (scope === "any" || scope === "hero") {
    targets.push(
      { kind: "hero", playerId: view.you },
      { kind: "hero", playerId: view.opponent.id },
    );
  }
  if (scope === "any" || scope === "minion") {
    for (const m of view.self.board) {
      targets.push({ kind: "minion", instanceId: m.instanceId });
    }
    for (const m of view.opponent.board) {
      targets.push({ kind: "minion", instanceId: m.instanceId });
    }
  }
  return targets;
}

function pushIfLegal(
  commands: Command[],
  view: PlayerView,
  command: Command,
): void {
  if (isLegalFromView(view, command) === true) commands.push(command);
}
