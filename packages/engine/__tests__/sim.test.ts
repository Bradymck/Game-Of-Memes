import { describe, expect, it } from "vitest";
import { getPolicy } from "@gom/ai";
import type { Difficulty } from "@gom/ai";
import { runMatches } from "../sim/aiVsAi";
import { VANILLA_SET } from "../sim/fixtures/vanillaSet";
import { hashState } from "../src/serialize";

/**
 * Phase 1 gate #5: a fixed-seed determinism test for the headless AI-vs-AI
 * harness, plus a termination smoke test across every difficulty pairing.
 *
 * `hashState` (already the engine's own canonical-hash primitive for golden
 * replays — see `src/serialize.ts` and `__tests__/replay.golden.test.ts`)
 * doubles here as a generic "hash any JSON-shaped value" function: `SimStats`
 * is plain, sorted-key-independent JSON data, so hashing it is exactly the
 * "committed expected stats hash" option the plan calls out (the
 * alternative — a committed JSON snapshot file — would just be this same
 * hash's pre-image, checked in as a `.json` fixture instead of a literal
 * string; a golden HASH is smaller and just as sensitive to drift). If a
 * future engine/AI change intentionally alters this batch's outcome, update
 * `EXPECTED_STATS_HASH` deliberately — same discipline as any other golden
 * fixture in this package (see `scripts/make-golden.ts`'s doc comment).
 */

const DETERMINISM_SEED = "sim-determinism-seed-v1";
const DETERMINISM_MATCHES = 50;

/** Regenerate with:
 *   pnpm --filter @gom/engine exec tsx -e '
 *     import { runMatches } from "./sim/aiVsAi";
 *     import { VANILLA_SET } from "./sim/fixtures/vanillaSet";
 *     import { getPolicy } from "@gom/ai";
 *     import { hashState } from "./src/serialize";
 *     const stats = runMatches({ matches: 50, seed: "sim-determinism-seed-v1",
 *       policyA: getPolicy("normal"), policyB: getPolicy("hard"), content: VANILLA_SET });
 *     console.log(hashState(stats));
 *   '
 * ...and only after confirming the behavior change was intentional.
 */
const EXPECTED_STATS_HASH = "50866d85165b6e81";

function runDeterminismBatch() {
  return runMatches({
    matches: DETERMINISM_MATCHES,
    seed: DETERMINISM_SEED,
    policyA: getPolicy("normal"),
    policyB: getPolicy("hard"),
    content: VANILLA_SET,
  });
}

describe("sim/aiVsAi determinism", () => {
  it("produces byte-identical SimStats across two runs of the same fixed-seed batch, with zero invariant violations and zero draws", () => {
    const first = runDeterminismBatch();
    const second = runDeterminismBatch();

    expect(second).toEqual(first);
    expect(first.games).toBe(DETERMINISM_MATCHES);
    expect(first.invariantViolations).toBe(0);
    expect(first.draws).toBe(0);
    expect(first.winsA + first.winsB).toBe(DETERMINISM_MATCHES);
  });

  it("matches a committed golden hash of the batch's stats (catches silent behavior drift)", () => {
    const stats = runDeterminismBatch();
    expect(hashState(stats)).toBe(EXPECTED_STATS_HASH);
  });

  it("terminates for all three difficulty pairings at 20 matches each, with zero invariant violations", () => {
    const difficulties: Difficulty[] = ["easy", "normal", "hard"];

    for (const a of difficulties) {
      for (const b of difficulties) {
        const stats = runMatches({
          matches: 20,
          seed: `sim-terminates-${a}-vs-${b}`,
          policyA: getPolicy(a),
          policyB: getPolicy(b),
          content: VANILLA_SET,
        });

        expect(stats.games).toBe(20);
        expect(stats.invariantViolations).toBe(0);
        expect(stats.winsA + stats.winsB + stats.draws).toBe(20);
        expect(stats.maxCommands).toBeLessThan(300);
      }
    }
  });
});
