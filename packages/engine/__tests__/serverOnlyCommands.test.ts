import { describe, it, expect } from "vitest";
import { applyCommand, legalCommands } from "../src/engine";
import { isLegalFromView } from "../src/isLegalFromView";
import { view } from "../src/view";
import { checkStepInvariants } from "../src/sim/invariants";
import type { MatchEvent } from "../src/types/events";
import { P1, P2, freshMainPhaseMatch, freshMatch } from "./fixtures/harness";

/**
 * Regression coverage for finding 4: before this change, `MatchRoom` (the
 * Cloudflare-Worker match server) hand-relabeled a real `Concede` event's
 * `reason` field from `"concede"` to `"timeout"` after the fact
 * (`relabelMatchEndedReason`) — an event the engine's own invariants would
 * have rejected as inconsistent had they ever run against wire output
 * (`reason: "timeout"` with no dedicated command producing it). `Timeout`
 * and `Abort` make that a real, first-class engine transition instead of a
 * server-side string edit.
 */
describe("Timeout command (server-only concede-by-timeout)", () => {
  it('ends the match with the opponent as winner and reason "timeout"', () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(state, { type: "Timeout", playerId: P1 }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.phase).toBe("gameOver");
    expect(result.state.winnerId).toBe(P2);
    expect(result.events).toContainEqual({
      type: "MatchEnded",
      reason: "timeout",
      winnerId: P2,
    });
  });

  it("is legal during the mulligan phase too", () => {
    const { ctx, state } = freshMatch();
    const result = applyCommand(state, { type: "Timeout", playerId: P2 }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.winnerId).toBe(P1);
  });

  it("rejects an unknown player", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(
      state,
      { type: "Timeout", playerId: "ghost" },
      ctx,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("UNKNOWN_PLAYER");
  });

  it("rejects a Timeout once the match is already over", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const ended = applyCommand(state, { type: "Concede", playerId: P1 }, ctx);
    expect(ended.ok).toBe(true);
    if (!ended.ok) return;
    const result = applyCommand(
      ended.state,
      { type: "Timeout", playerId: P2 },
      ctx,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("MATCH_OVER");
  });
});

describe("Abort command (server-only, no-fault match end)", () => {
  it('ends the match with no winner and reason "aborted"', () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(state, { type: "Abort" }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.phase).toBe("gameOver");
    expect(result.state.winnerId).toBeNull();
    expect(result.events).toContainEqual({
      type: "MatchEnded",
      reason: "aborted",
      winnerId: null,
    });
  });

  it("rejects an Abort once the match is already over", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const ended = applyCommand(state, { type: "Abort" }, ctx);
    expect(ended.ok).toBe(true);
    if (!ended.ok) return;
    const result = applyCommand(ended.state, { type: "Abort" }, ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("MATCH_OVER");
  });
});

describe("legalCommands never offers Timeout or Abort", () => {
  it("across mulligan and main phase, for either player", () => {
    const { ctx, state: mulliganState } = freshMatch();
    const { ctx: ctx2, state: mainState } = freshMainPhaseMatch();
    for (const [c, s] of [
      [ctx, mulliganState],
      [ctx2, mainState],
    ] as const) {
      for (const playerId of [P1, P2]) {
        const commands = legalCommands(s, playerId, c);
        expect(commands.some((cmd) => cmd.type === "Timeout")).toBe(false);
        expect(commands.some((cmd) => cmd.type === "Abort")).toBe(false);
      }
    }
  });
});

describe("isLegalFromView rejects Timeout/Abort unconditionally", () => {
  it("rejects Timeout for both the viewer and the opponent", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const p1View = view(state, P1, ctx);
    expect(isLegalFromView(p1View, { type: "Timeout", playerId: P1 })).toEqual({
      legal: false,
      code: "UNKNOWN_COMMAND",
      message: expect.stringContaining("server-only"),
    });
    expect(isLegalFromView(p1View, { type: "Timeout", playerId: P2 })).toEqual({
      legal: false,
      code: "UNKNOWN_COMMAND",
      message: expect.stringContaining("server-only"),
    });
  });

  it("rejects Abort regardless of viewer", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const p1View = view(state, P1, ctx);
    const p2View = view(state, P2, ctx);
    expect(isLegalFromView(p1View, { type: "Abort" })).toEqual({
      legal: false,
      code: "UNKNOWN_COMMAND",
      message: expect.stringContaining("server-only"),
    });
    expect(isLegalFromView(p2View, { type: "Abort" })).toEqual({
      legal: false,
      code: "UNKNOWN_COMMAND",
      message: expect.stringContaining("server-only"),
    });
  });
});

describe("checkStepInvariants: MatchEnded reason/winnerId consistency", () => {
  it("accepts a real Timeout transition (reason matches the command applied)", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(state, { type: "Timeout", playerId: P1 }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const violations = checkStepInvariants(
      state,
      result.state,
      result.events,
      ctx,
      new Set(),
    );
    expect(violations).toEqual([]);
  });

  it("accepts a real Abort transition", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(state, { type: "Abort" }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const violations = checkStepInvariants(
      state,
      result.state,
      result.events,
      ctx,
      new Set(),
    );
    expect(violations).toEqual([]);
  });

  it('flags a forged "aborted" event that still names a winner', () => {
    const { ctx, state } = freshMainPhaseMatch();
    const after = { ...state, phase: "gameOver" as const, winnerId: P2 };
    const forgedEvents: MatchEvent[] = [
      { type: "MatchEnded", reason: "aborted", winnerId: P2 },
    ];
    const violations = checkStepInvariants(
      state,
      after,
      forgedEvents,
      ctx,
      new Set(),
    );
    expect(violations).toContainEqual(
      expect.objectContaining({ code: "MATCH_ENDED_WITHOUT_VALID_REASON" }),
    );
  });

  it('flags a forged "timeout" event with no winner', () => {
    const { ctx, state } = freshMainPhaseMatch();
    const after = { ...state, phase: "gameOver" as const, winnerId: null };
    const forgedEvents: MatchEvent[] = [
      { type: "MatchEnded", reason: "timeout", winnerId: null },
    ];
    const violations = checkStepInvariants(
      state,
      after,
      forgedEvents,
      ctx,
      new Set(),
    );
    expect(violations).toContainEqual(
      expect.objectContaining({ code: "MATCH_ENDED_WITHOUT_VALID_REASON" }),
    );
  });
});
