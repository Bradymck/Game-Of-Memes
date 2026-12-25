import { describe, expect, it } from "vitest";
import type { MatchEndReason } from "@gom/engine";
import { REASON_LABEL } from "../game-over-screen";

// Regression: `Record<MatchEndReason, string>` didn't have an "aborted"
// entry when the engine's `MatchEndReason` union grew a fourth member
// (`AbortCommand`, phase 4's room-expiry safety net) — `tsc` would fail to
// compile `game-over-screen.tsx` today if this ever regresses, since a
// `Record<MatchEndReason, string>` missing a case is a type error, not a
// silent runtime gap. This test pins the actual label text too.
describe("REASON_LABEL", () => {
  const reasons: MatchEndReason[] = [
    "hero_death",
    "concede",
    "timeout",
    "aborted",
  ];

  it("has a label for every MatchEndReason, including the newer 'aborted'", () => {
    for (const reason of reasons) {
      expect(typeof REASON_LABEL[reason]).toBe("string");
      expect(REASON_LABEL[reason].length).toBeGreaterThan(0);
    }
    expect(Object.keys(REASON_LABEL).sort()).toEqual([...reasons].sort());
  });

  it("labels an aborted match distinctly from a concede or timeout", () => {
    expect(REASON_LABEL.aborted).toBe("Match aborted");
    expect(REASON_LABEL.aborted).not.toBe(REASON_LABEL.concede);
    expect(REASON_LABEL.aborted).not.toBe(REASON_LABEL.timeout);
  });
});
