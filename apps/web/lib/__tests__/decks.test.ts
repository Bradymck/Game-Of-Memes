import { describe, expect, it } from "vitest";
import { DEFAULT_RULESET } from "@gom/engine";
import { validateDeck, type LegacyCard } from "@gom/content";
import { buildLegacyDeck, getStarterDeck } from "../decks";

function legacyCard(contractAddress: string, tokenId: string): LegacyCard {
  return {
    id: `${contractAddress}-${tokenId}`,
    name: `Card #${tokenId}`,
    image: "https://example.test/art.png",
    rarity: "common",
    attack: 2,
    health: 2,
    mana: 2,
    ticker: "$TEST",
    contractAddress,
    tokenId,
  };
}

describe("getStarterDeck", () => {
  it("returns a legal, deckSize-length deck", () => {
    const { registry, deck } = getStarterDeck("decks-test-seed-1");
    expect(deck).toHaveLength(DEFAULT_RULESET.deckSize);
    expect(validateDeck(deck, registry)).toEqual({ ok: true });
  });

  it("is deterministic for the same seed", () => {
    const a = getStarterDeck("decks-test-seed-2");
    const b = getStarterDeck("decks-test-seed-2");
    expect(a.deck).toEqual(b.deck);
  });

  it("differs for a different seed", () => {
    const a = getStarterDeck("decks-test-seed-3a");
    const b = getStarterDeck("decks-test-seed-3b");
    expect(a.deck).not.toEqual(b.deck);
  });
});

describe("buildLegacyDeck", () => {
  it("uses only owned cards when the wallet has exactly deckSize legal cards", () => {
    const cards = Array.from({ length: 30 }, (_, i) =>
      legacyCard("0xabc", String(i)),
    );
    const { deck, info } = buildLegacyDeck(cards);
    expect(deck).toHaveLength(30);
    expect(info.ownedCount).toBe(30);
    expect(info.starterFillerCount).toBe(0);
    expect(info.truncated).toBe(false);
    expect(info.validation).toEqual({ ok: true });
  });

  it("tops up with varied starter cards when the wallet owns fewer than deckSize", () => {
    const cards = Array.from({ length: 5 }, (_, i) =>
      legacyCard("0xabc", String(i)),
    );
    const { deck, info } = buildLegacyDeck(cards);
    expect(deck).toHaveLength(30);
    expect(info.ownedCount).toBe(5);
    expect(info.starterFillerCount).toBe(25);
    expect(info.truncated).toBe(false);
    expect(info.validation).toEqual({ ok: true });

    // Never a single duplicated card padding out the rest — the filler is
    // drawn from many distinct starter ids, each still respecting its own
    // copy cap.
    const fillerIds = deck.slice(5);
    expect(new Set(fillerIds).size).toBeGreaterThan(1);
  });

  it("truncates when the wallet owns more than deckSize legal cards", () => {
    const cards = Array.from({ length: 40 }, (_, i) =>
      legacyCard("0xabc", String(i)),
    );
    const { deck, info } = buildLegacyDeck(cards);
    expect(deck).toHaveLength(30);
    expect(info.ownedCount).toBe(30);
    expect(info.truncated).toBe(true);
    expect(info.validation).toEqual({ ok: true });
  });

  it("is a seeded shuffle, not a fixed leading slice of the starter pool", () => {
    // Regression: filler used to be `starterPool().slice(0, fillerNeeded)`
    // — the exact same leading N cards, in STARTER_SET's own declaration
    // order, for every wallet needing that many fillers. Two different
    // seeds must produce different filler, and the same seed must
    // reproduce the same filler.
    const cards = Array.from({ length: 5 }, (_, i) =>
      legacyCard("0xabc", String(i)),
    );

    const a = buildLegacyDeck(cards, DEFAULT_RULESET, "decks-filler-seed-a");
    const b = buildLegacyDeck(cards, DEFAULT_RULESET, "decks-filler-seed-b");
    const aAgain = buildLegacyDeck(
      cards,
      DEFAULT_RULESET,
      "decks-filler-seed-a",
    );

    expect(a.deck.slice(5)).not.toEqual(b.deck.slice(5));
    expect(a.deck).toEqual(aAgain.deck);
  });

  it("respects a custom ruleset's deckSize", () => {
    const smallRuleset = { ...DEFAULT_RULESET, deckSize: 6 };
    const cards = Array.from({ length: 2 }, (_, i) =>
      legacyCard("0xabc", String(i)),
    );
    const { deck, info } = buildLegacyDeck(cards, smallRuleset);
    expect(deck).toHaveLength(6);
    expect(info.ownedCount).toBe(2);
    expect(info.starterFillerCount).toBe(4);
    expect(info.validation).toEqual({ ok: true });
  });
});
