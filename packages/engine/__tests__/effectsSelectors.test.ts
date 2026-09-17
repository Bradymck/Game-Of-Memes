import { describe, it, expect } from "vitest";
import { resolveEffects } from "../src/effects/resolveQueue";
import type { QueuedEffect } from "../src/types/effects";
import { getHealth } from "../src/rules/stats";
import { repeatedDeck, cycledDeck } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  playCardByDefinition,
} from "./fixtures/harness";

describe("target selectors", () => {
  it("self: resolves to the effect's own source instance", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
    });
    const { state, instanceId } = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "vanilla-2-2",
    );

    const result = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "grantKeyword",
            selector: { kind: "self" },
            keyword: "Taunt",
          },
          sourceInstanceId: instanceId,
          controllerId: P1,
        },
      ],
      ctx,
    );
    const card = result.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === instanceId,
    )!;
    expect(card.keywords).toContain("Taunt");
  });

  it("self: no-op (not a crash) when the source is no longer on a board", () => {
    const { ctx, state } = freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET });
    const result = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "grantKeyword",
            selector: { kind: "self" },
            keyword: "Taunt",
          },
          sourceInstanceId: "does-not-exist",
          controllerId: P1,
        },
      ],
      ctx,
    );
    expect(result.events).toHaveLength(0);
    expect(result.state).toEqual(state);
  });

  it("chosen: resolves a minion or hero TargetRef", () => {
    const { ctx, state } = freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET });
    const heroHit = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 4,
          },
          sourceInstanceId: "n/a",
          controllerId: P1,
          chosenTarget: { kind: "hero", playerId: P2 },
        },
      ],
      ctx,
    );
    expect(heroHit.state.players[P2]!.heroHealth).toBe(26);
  });

  it("chosen: resolves to no targets (not a crash) when no chosenTarget was supplied", () => {
    const { ctx, state } = freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET });
    const result = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 4,
          },
          sourceInstanceId: "n/a",
          controllerId: P1,
          // chosenTarget intentionally omitted
        },
      ],
      ctx,
    );
    expect(result.events).toHaveLength(0);
  });

  it("allMinions(self/opponent): only targets the correct side", () => {
    const { ctx, state: mulliganState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: cycledDeck(["vanilla-1-1", "vanilla-2-2"]),
      deckP2: cycledDeck(["vanilla-1-1", "vanilla-2-2"]),
    });
    const p1a = playCardByDefinition(ctx, mulliganState, P1, "vanilla-1-1");
    const p1b = playCardByDefinition(ctx, p1a.state, P1, "vanilla-2-2");

    const result = resolveEffects(
      p1b.state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "allMinions", side: "self" },
            amount: 1,
          },
          sourceInstanceId: "n/a",
          controllerId: P1,
        },
      ],
      ctx,
    );
    const board = result.state.players[P1]!.zones.board;
    expect(board.find((c) => c.instanceId === p1a.instanceId)).toBeUndefined(); // 1/1 died
    const survivor = board.find((c) => c.instanceId === p1b.instanceId)!;
    expect(getHealth(survivor)).toBe(1);
    expect(result.state.players[P2]!.zones.board).toHaveLength(0);
  });

  it("randomEnemyMinion: deterministic for a fixed seed/cursor, no-op on an empty board", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      seed: "selectors-determinism-seed",
      deckP1: repeatedDeck("vanilla-2-2"),
      deckP2: cycledDeck(["m-a1-h3", "m-a2-h3", "m-a2-h4"]),
    });
    // P2 can't act during P1's turn, so end it first, then give P2 three
    // minions to pick a random target from.
    const endTurnResult = requireOk(
      applyCommandDirect(state, { type: "EndTurn", playerId: P1 }, ctx),
    );
    const p2c = playCardByDefinition(ctx, endTurnResult, P2, "m-a1-h3");
    const p2d = playCardByDefinition(ctx, p2c.state, P2, "m-a2-h3");
    const p2e = playCardByDefinition(ctx, p2d.state, P2, "m-a2-h4");

    const queue: QueuedEffect[] = [
      {
        effect: {
          kind: "dealDamage",
          selector: { kind: "randomEnemyMinion" },
          amount: 1,
        },
        sourceInstanceId: "n/a",
        controllerId: P1,
      },
    ];
    const run1 = resolveEffects(p2e.state, queue, ctx);
    const run2 = resolveEffects(p2e.state, queue, ctx);
    expect(run1.events).toEqual(run2.events);
    expect(run1.state.rngCursor).toBe(run2.state.rngCursor);

    const emptyBoardResult = resolveEffects(
      freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET }).state,
      queue,
      ctx,
    );
    expect(emptyBoardResult.events).toHaveLength(0);
  });

  it("heroSelf / heroOpponent: resolve relative to the effect's controller", () => {
    const { ctx, state } = freshMainPhaseMatch({ ruleset: BIG_MANA_RULESET });
    const result = resolveEffects(
      state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "heroSelf" },
            amount: 1,
          },
          sourceInstanceId: "n/a",
          controllerId: P1,
        },
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "heroOpponent" },
            amount: 2,
          },
          sourceInstanceId: "n/a",
          controllerId: P1,
        },
      ],
      ctx,
    );
    expect(result.state.players[P1]!.heroHealth).toBe(29);
    expect(result.state.players[P2]!.heroHealth).toBe(28);
  });
});

// Small local helpers kept file-scoped rather than added to the shared
// harness, since only this determinism test needs a raw EndTurn.
import { applyCommand } from "../src/engine";
import type { ApplyCommandResult } from "../src/engine";
import type { MatchState } from "../src/types/state";
import type { EngineContext } from "../src/types/cards";
import type { Command } from "../src/types/commands";

function applyCommandDirect(
  state: MatchState,
  command: Command,
  ctx: EngineContext,
): ApplyCommandResult {
  return applyCommand(state, command, ctx);
}

function requireOk(result: ApplyCommandResult): MatchState {
  if (!result.ok) throw new Error(`expected ok, got: ${result.error.message}`);
  return result.state;
}
