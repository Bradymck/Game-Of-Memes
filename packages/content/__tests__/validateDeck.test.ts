import { describe, expect, it } from "vitest";
import { DEFAULT_RULESET } from "@gom/engine";
import { createRegistry } from "../src/registry";
import { STARTER_SET } from "../src/starter";
import { validateDeck } from "../src/validateDeck";

const registry = createRegistry(STARTER_SET);

function capFor(rarity: string): number {
  return rarity === "Legendary" || rarity === "Mythic" ? 1 : 2;
}

/**
 * Deterministically fills `size` slots with LEGAL copies (respecting each
 * definition's own copy cap) drawn from `STARTER_SET`, skipping any id in
 * `exclude`. Used to pad a deck up to `deckSize` with cards that
 * contribute no violation of their own, so each test below isolates
 * exactly the one violation it names.
 */
function legalFiller(size: number, exclude: Set<string> = new Set()): string[] {
  const filler: string[] = [];
  for (const def of STARTER_SET) {
    if (exclude.has(def.id)) continue;
    const cap = capFor(def.rarity);
    for (let i = 0; i < cap && filler.length < size; i++) {
      filler.push(def.id);
    }
    if (filler.length >= size) break;
  }
  if (filler.length < size) {
    throw new Error(
      `legalFiller: STARTER_SET can't legally fill ${size} slots (excluding ${exclude.size} id(s))`,
    );
  }
  return filler;
}

describe("validateDeck", () => {
  it("accepts a legal 30-card deck at the copy caps", () => {
    const deck = legalFiller(30);
    expect(deck).toHaveLength(30);
    expect(validateDeck(deck, registry)).toEqual({ ok: true });
  });

  it("rejects a deck that isn't exactly deckSize cards", () => {
    const tooFew = legalFiller(10);
    const result = validateDeck(tooFew, registry);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual([
        {
          code: "WRONG_SIZE",
          message: expect.stringContaining("10"),
        },
      ]);
    }
  });

  it("rejects unknown card ids", () => {
    const deck = ["not-a-real-card", ...legalFiller(29)];
    const result = validateDeck(deck, registry);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatchObject({
        code: "UNKNOWN_CARD",
        message: expect.stringContaining("not-a-real-card"),
      });
    }
  });

  it("rejects more than 2 copies of a Common/Rare/Epic definition", () => {
    const exclude = new Set(["common-pup"]);
    const deck = [
      "common-pup",
      "common-pup",
      "common-pup",
      ...legalFiller(27, exclude),
    ];
    const result = validateDeck(deck, registry);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatchObject({
        code: "TOO_MANY_COPIES",
        message: expect.stringContaining("common-pup"),
      });
    }
  });

  it("rejects more than 1 copy of a Legendary or Mythic definition", () => {
    const exclude = new Set(["legendary-titan"]);
    const deck = [
      "legendary-titan",
      "legendary-titan",
      ...legalFiller(28, exclude),
    ];
    const result = validateDeck(deck, registry);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatchObject({
        code: "TOO_MANY_COPIES",
        message: expect.stringContaining("legendary-titan"),
      });
    }
  });

  it("exempts legacy/-prefixed ids from the per-definition copy cap", () => {
    const legacyRegistry = createRegistry([
      ...STARTER_SET,
      {
        id: "legacy/0xabc-1",
        name: "Legacy Card",
        type: "Creature",
        manaCost: 2,
        attack: 2,
        health: 2,
        keywords: [],
        effects: [],
        rarity: "Common",
        metadata: { image: "/placeholder.svg", ticker: "$LEGACY" },
      },
    ]);
    // 30 copies of the same legacy id would fail the normal cap, but is
    // legal here because generic/legacy definitions are uncapped.
    const deck = Array.from({ length: 30 }, () => "legacy/0xabc-1");
    expect(validateDeck(deck, legacyRegistry)).toEqual({ ok: true });
  });

  it("collects multiple violations in one pass", () => {
    const exclude = new Set(["common-pup"]);
    const deck = [
      "common-pup",
      "common-pup",
      "common-pup",
      "unknown-1",
      ...legalFiller(26, exclude),
    ];
    expect(deck).toHaveLength(30);
    const result = validateDeck(deck, registry);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const codes = result.errors.map((e) => e.code).sort();
      expect(codes).toEqual(["TOO_MANY_COPIES", "UNKNOWN_CARD"]);
    }
  });

  it("respects a custom ruleset's deckSize", () => {
    const smallRuleset = { ...DEFAULT_RULESET, deckSize: 4 };
    const deck = ["common-pup", "common-slime", "common-guard", "common-scout"];
    expect(validateDeck(deck, registry, smallRuleset)).toEqual({ ok: true });
  });
});
