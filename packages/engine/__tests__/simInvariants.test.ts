import { describe, it, expect } from "vitest";
import { applyCommand } from "../src/engine";
import { checkStepInvariants } from "../src/sim/invariants";
import { DEFAULT_RULESET } from "../src/constants";
import { P1, P2, freshMainPhaseMatch } from "./fixtures/harness";

/**
 * `sim/invariants.ts::checkStepInvariants`'s own hidden-info leak check,
 * exercised directly (not just via `__tests__/invariants.property.test.ts`'s
 * random playthroughs) so the fix's two specific claims are each pinned
 * down with a targeted repro: (1) the check now actually looks at ids that
 * left a hidden zone during the step being checked, instead of silently
 * excluding them, and (2) it doesn't false-positive on the ONE mechanic
 * that legitimately does that every match — a hand-cap burn.
 */
describe("checkStepInvariants: hidden-info leak detection", () => {
  it("catches a hidden card surfacing in a public zone with no legitimizing event backing it", () => {
    // Old code built `hiddenIds` from the AFTER state's opponent hand+deck
    // — an id that left the opponent's hand/deck during this exact step
    // was therefore never even a candidate to check, no matter WHY it
    // left. That's not "confirmed safe", it's "never looked at": a bug
    // that quietly moved a still-hidden card onto the board with no
    // `CardPlayed`/`MinionSummoned`/`CardBurned` event to justify it would
    // sail through undetected. This constructs exactly that: take a real
    // card out of P2's real hand and splice it onto P2's board directly
    // (test-only tampering — nothing in the real engine does this), with
    // an empty event list (no legitimizing event at all), and confirm the
    // fixed check flags it.
    const { ctx, state: before } = freshMainPhaseMatch();
    const leaked = before.players[P2]!.zones.hand[0]!;

    const after = {
      ...before,
      players: {
        ...before.players,
        [P2]: {
          ...before.players[P2]!,
          zones: {
            ...before.players[P2]!.zones,
            hand: before.players[P2]!.zones.hand.filter(
              (c) => c.instanceId !== leaked.instanceId,
            ),
            board: [...before.players[P2]!.zones.board, leaked],
          },
        },
      },
    };

    const violations = checkStepInvariants(
      before,
      after,
      [],
      ctx,
      new Set<string>(),
    );
    expect(violations).toContainEqual(
      expect.objectContaining({ code: "HIDDEN_INSTANCE_LEAKED_IN_VIEW" }),
    );
  });

  it("does not flag the real, legitimate hand-cap CardBurned mechanic as a leak", () => {
    // The fix must not turn "hiddenIds now includes ids that left the
    // hidden zone this step" into a flood of false positives against the
    // one mechanic that does this on purpose every match: a card burned
    // off the top of the deck because the hand was full. `CardBurned` is
    // documented as public-by-design in `projectEvents.ts`'s redaction
    // table; this proves the invariant check actually honors that.
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: { ...DEFAULT_RULESET, handCap: 4, startingHandSize: 4 },
    });
    const before = state;
    const result = applyCommand(before, { type: "EndTurn", playerId: P1 }, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Sanity: this step really did burn a card (real mechanic, not a
    // no-op) — otherwise the "no false positive" claim below is untested.
    expect(result.events.some((e) => e.type === "CardBurned")).toBe(true);

    const violations = checkStepInvariants(
      before,
      result.state,
      result.events,
      ctx,
      new Set<string>(),
    );
    expect(violations).toEqual([]);
  });
});
