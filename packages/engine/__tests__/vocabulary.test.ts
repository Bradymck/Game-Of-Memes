import { describe, expect, it } from "vitest";
import {
  EFFECT_KINDS,
  TRIGGER_KINDS,
  SELECTOR_KINDS,
  KEYWORDS,
} from "../src/index";

/**
 * Locks the runtime vocabulary arrays `packages/content`'s
 * `verifyContent.ts` validates generated content against (finding: "the
 * vocabulary check hand-copies the engine union and only checks effect
 * kinds"). The real drift protection is the compile-time
 * `AssertExactMembers` check colocated with each array in
 * `types/effects.ts`/`types/cards.ts` (deleting a union member and
 * forgetting to update its array fails `tsc`, verified manually while
 * building this); this test is the runtime companion that fails a plain
 * `vitest run` too, and pins the actual expected values so a silent
 * addition to one list without the other is visible in a diff.
 */
describe("engine vocabulary exports", () => {
  it("EFFECT_KINDS has no duplicates and matches the documented effect primitives", () => {
    expect(new Set(EFFECT_KINDS).size).toBe(EFFECT_KINDS.length);
    expect([...EFFECT_KINDS].sort()).toEqual(
      [
        "buff",
        "dealDamage",
        "destroy",
        "draw",
        "freeze",
        "grantKeyword",
        "heal",
        "sequence",
        "silence",
        "summon",
      ].sort(),
    );
  });

  it("TRIGGER_KINDS has no duplicates and matches the documented triggers", () => {
    expect(new Set(TRIGGER_KINDS).size).toBe(TRIGGER_KINDS.length);
    expect([...TRIGGER_KINDS].sort()).toEqual(
      ["aura", "battlecry", "deathrattle", "turnEnd", "turnStart"].sort(),
    );
  });

  it("SELECTOR_KINDS has no duplicates and matches the documented selectors", () => {
    expect(new Set(SELECTOR_KINDS).size).toBe(SELECTOR_KINDS.length);
    expect([...SELECTOR_KINDS].sort()).toEqual(
      [
        "allMinions",
        "chosen",
        "heroOpponent",
        "heroSelf",
        "randomEnemyMinion",
        "self",
      ].sort(),
    );
  });

  it("KEYWORDS has no duplicates and matches the documented keywords", () => {
    expect(new Set(KEYWORDS).size).toBe(KEYWORDS.length);
    expect([...KEYWORDS].sort()).toEqual(
      ["Charge", "DivineShield", "Taunt", "Windfury"].sort(),
    );
  });
});
