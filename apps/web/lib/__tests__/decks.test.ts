import { describe, expect, it } from "vitest";
import { DEFAULT_RULESET } from "@gom/engine";
import type { CardDefinition } from "@gom/engine";
import { deckEntryDefinitionId } from "@gom/protocol";
import {
  STARTER_SET,
  UNRESTRICTED_FORMAT,
  validateDeck,
  type CardInstance,
  type DeckFormat,
} from "@gom/content";
import {
  buildCollectionDeck,
  fullCatalogRegistry,
  getAiDeck,
  getStarterDeck,
} from "../decks";

const CONTRACT = "0xTestContract00000000000000000000000000";

function fakeDefinition(
  id: string,
  rarity: CardDefinition["rarity"] = "Common",
): CardDefinition {
  return {
    id,
    name: id,
    type: "Creature",
    manaCost: 2,
    attack: 2,
    health: 2,
    keywords: [],
    effects: [],
    rarity,
    metadata: { image: "https://example.test/art.png", ticker: "$TEST" },
  };
}

function fakeInstance(
  definitionId: string,
  tokenId: string,
  opts: { pending?: boolean; pendingReason?: "NO_METADATA" } = {},
): CardInstance {
  return {
    contractAddress: CONTRACT,
    chainId: 8453,
    tokenId,
    definitionId,
    contentVersion: "test-0.0.0",
    ...(opts.pending ? { pending: true } : {}),
    ...(opts.pendingReason ? { pendingReason: opts.pendingReason } : {}),
  };
}

/** Every generic-collapsed test instance shares this one id — no per-id
 * copy cap applies (`isGenericDefinitionId`), so N instances of it is
 * always exactly N legal deck slots, mirroring a real sparse-collection
 * generic id like `"based-kids/common-generic"`. */
const GENERIC_ID = "test-collection/common-generic";
const GENERIC_DEF = fakeDefinition(GENERIC_ID);

/**
 * REVIEW FINDING #11 (MINOR, fixed): renamed from `ONLINE_FORMAT`. Naming
 * this after "online" was itself the stale-behavior bug: this collection's
 * REAL online format (`apps/match`'s `ONLINE_FORMAT`, `Lobby.ts`) sets
 * `allowPending: true` (Phase 2c's server-side pending-card verification
 * — a verified pending card IS playable online). This fixture is just a
 * generic `allowPending: false` format for exercising that mechanism in
 * general (still a real, supported option — e.g. a hypothetical future
 * ranked format), no longer implying it's what "online" currently uses.
 */
const PENDING_DISALLOWED_FORMAT: DeckFormat = Object.freeze({
  name: "pending-disallowed",
  policy: "unrestricted",
  allowPending: false,
});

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

describe("getAiDeck", () => {
  it("returns a legal, deckSize-length deck built from the published catalog", () => {
    const { registry, deck } = getAiDeck("ai-deck-seed-1");
    expect(deck).toHaveLength(DEFAULT_RULESET.deckSize);
    expect(validateDeck(deck, registry)).toEqual({ ok: true });
  });

  it("draws from more than just the starter set", () => {
    const { deck } = getAiDeck("ai-deck-seed-2");
    const starterIds = new Set(STARTER_SET.map((d) => d.id));
    expect(deck.some((id) => !starterIds.has(id))).toBe(true);
  });

  it("is deterministic for the same seed", () => {
    const a = getAiDeck("ai-deck-seed-3");
    const b = getAiDeck("ai-deck-seed-3");
    expect(a.deck).toEqual(b.deck);
  });
});

describe("buildCollectionDeck", () => {
  it("uses only owned (generic) instances when the wallet has exactly deckSize", () => {
    const instances = Array.from({ length: 30 }, (_, i) =>
      fakeInstance(GENERIC_ID, String(i)),
    );
    const { deck, info } = buildCollectionDeck(
      { instances, definitions: [GENERIC_DEF, ...STARTER_SET] },
      "seed-a",
    );
    expect(deck).toHaveLength(30);
    expect(info.ownedCount).toBe(30);
    expect(info.starterFillerCount).toBe(0);
    expect(info.truncated).toBe(false);
    expect(info.validation).toEqual({ ok: true });
  });

  it("tops up with starter cards when the wallet owns fewer than deckSize", () => {
    const instances = Array.from({ length: 5 }, (_, i) =>
      fakeInstance(GENERIC_ID, String(i)),
    );
    const { deck, info } = buildCollectionDeck(
      { instances, definitions: [GENERIC_DEF, ...STARTER_SET] },
      "seed-b",
    );
    expect(deck).toHaveLength(30);
    expect(info.ownedCount).toBe(5);
    expect(info.starterFillerCount).toBe(25);
    expect(info.truncated).toBe(false);
    expect(info.validation).toEqual({ ok: true });
    expect(new Set(deck.slice(5)).size).toBeGreaterThan(1);
  });

  it("truncates when the wallet owns more than deckSize legal instances", () => {
    const instances = Array.from({ length: 40 }, (_, i) =>
      fakeInstance(GENERIC_ID, String(i)),
    );
    const { deck, info } = buildCollectionDeck(
      { instances, definitions: [GENERIC_DEF, ...STARTER_SET] },
      "seed-c",
    );
    expect(deck).toHaveLength(30);
    expect(info.ownedCount).toBe(30);
    expect(info.truncated).toBe(true);
    expect(info.validation).toEqual({ ok: true });
  });

  it("caps a rich (non-generic) id's copies at 2 (1 for Legendary/Mythic)", () => {
    const richCommon = fakeDefinition("rich/common-hero", "Common");
    const richLegendary = fakeDefinition("rich/legendary-hero", "Legendary");
    const instances = [
      ...Array.from({ length: 5 }, (_, i) =>
        fakeInstance(richCommon.id, `common-${i}`),
      ),
      ...Array.from({ length: 3 }, (_, i) =>
        fakeInstance(richLegendary.id, `legendary-${i}`),
      ),
    ];
    const { deck, info } = buildCollectionDeck(
      {
        instances,
        definitions: [richCommon, richLegendary, ...STARTER_SET],
      },
      "seed-d",
    );
    expect(deck.filter((id) => id === richCommon.id)).toHaveLength(2);
    expect(deck.filter((id) => id === richLegendary.id)).toHaveLength(1);
    // 2 + 1 = 3 owned slots used; the rest is starter filler.
    expect(info.ownedCount).toBe(3);
    expect(info.starterFillerCount).toBe(27);
    expect(info.validation).toEqual({ ok: true });
  });

  it("solo (default UNRESTRICTED_FORMAT) includes pending instances", () => {
    const richDef = fakeDefinition("rich/pending-hero", "Common");
    const instances = [fakeInstance(richDef.id, "1", { pending: true })];
    const { deck, info } = buildCollectionDeck(
      { instances, definitions: [richDef, ...STARTER_SET] },
      "seed-e",
      { format: UNRESTRICTED_FORMAT },
    );
    // Phase 2c: a pending instance's slot is a `PendingDeckEntry` object
    // (carrying the token reference), not a bare string — see
    // `BuildCollectionDeckResult.deck`'s own doc comment.
    expect(deck.map(deckEntryDefinitionId)).toContain(richDef.id);
    const entry = deck.find((e) => deckEntryDefinitionId(e) === richDef.id);
    expect(entry).toEqual({
      definitionId: richDef.id,
      contractAddress: CONTRACT,
      tokenId: "1",
    });
    expect(info.pendingExcludedCount).toBe(0);
    expect(info.validation).toEqual({ ok: true });
  });

  it("a format with allowPending: false excludes pending instances entirely (review finding #11: this is no longer what apps/match's real ONLINE_FORMAT does — see PENDING_DISALLOWED_FORMAT's own doc comment)", () => {
    const richDef = fakeDefinition("rich/pending-hero-2", "Common");
    const instances = [
      fakeInstance(richDef.id, "1", { pending: true }),
      fakeInstance(GENERIC_ID, "2"),
    ];
    const { deck, info } = buildCollectionDeck(
      { instances, definitions: [richDef, GENERIC_DEF, ...STARTER_SET] },
      "seed-f",
      { format: PENDING_DISALLOWED_FORMAT },
    );
    expect(deck).not.toContain(richDef.id);
    expect(info.pendingExcludedCount).toBe(1);
    expect(info.ownedCount).toBe(1);
    expect(info.validation).toEqual({ ok: true });
  });

  it("is a seeded shuffle: same seed reproduces, different seed can differ", () => {
    // A single shared generic id (or too few distinct ids to matter)
    // shuffles to the same visible deck regardless of seed — this needs
    // MORE than deckSize owned instances spread across several DISTINCT
    // generic-like ids so truncation's cut point can actually land
    // differently depending on shuffle order.
    const genericDefs = Array.from({ length: 5 }, (_, i) =>
      fakeDefinition(`test-collection/kind-${i}-generic`),
    );
    const instances = genericDefs.flatMap((def, defIdx) =>
      Array.from({ length: 8 }, (_, i) =>
        fakeInstance(def.id, `${defIdx}-${i}`),
      ),
    ); // 40 owned instances across 5 distinct ids, deckSize is 30
    const definitions = [...genericDefs, ...STARTER_SET];
    const a = buildCollectionDeck({ instances, definitions }, "seed-g-a");
    const aAgain = buildCollectionDeck({ instances, definitions }, "seed-g-a");
    const b = buildCollectionDeck({ instances, definitions }, "seed-g-b");
    expect(a.deck).toEqual(aAgain.deck);
    expect(a.deck).not.toEqual(b.deck);
  });

  it("respects a custom ruleset's deckSize", () => {
    const smallRuleset = { ...DEFAULT_RULESET, deckSize: 6 };
    const instances = Array.from({ length: 2 }, (_, i) =>
      fakeInstance(GENERIC_ID, String(i)),
    );
    const { deck, info } = buildCollectionDeck(
      { instances, definitions: [GENERIC_DEF, ...STARTER_SET] },
      "seed-h",
      { rules: smallRuleset },
    );
    expect(deck).toHaveLength(6);
    expect(info.ownedCount).toBe(2);
    expect(info.starterFillerCount).toBe(4);
    expect(info.validation).toEqual({ ok: true });
  });

  describe("review finding #3 (MAJOR): NO_METADATA instances", () => {
    it("excludes a NO_METADATA instance from the deck entirely, even when the format allows pending cards, and counts it separately", () => {
      const richDef = fakeDefinition("rich/pending-hero-3", "Common");
      const instances = [
        fakeInstance("rich/pending-no-metadata", "1", {
          pending: true,
          pendingReason: "NO_METADATA",
        }),
        fakeInstance(GENERIC_ID, "2"),
      ];
      const { deck, info } = buildCollectionDeck(
        { instances, definitions: [richDef, GENERIC_DEF, ...STARTER_SET] },
        "seed-nometa",
        { format: UNRESTRICTED_FORMAT },
      );
      expect(deck).not.toContain("rich/pending-no-metadata");
      expect(
        deck.some(
          (e) => deckEntryDefinitionId(e) === "rich/pending-no-metadata",
        ),
      ).toBe(false);
      expect(info.noMetadataExcludedCount).toBe(1);
      expect(info.pendingExcludedCount).toBe(0); // never double-counted
      expect(info.ownedCount).toBe(1); // only the generic instance
    });

    it("REGRESSION (review finding #3, MAJOR): two DIFFERENT NO_METADATA instances (sharing the SAME sentinel id) never overwrite each other's token reference — both are simply excluded, never one silently standing in for the other", () => {
      const instances = [
        fakeInstance("rich/pending-no-metadata", "1", {
          pending: true,
          pendingReason: "NO_METADATA",
        }),
        fakeInstance("rich/pending-no-metadata", "2", {
          pending: true,
          pendingReason: "NO_METADATA",
        }),
        fakeInstance(GENERIC_ID, "3"),
      ];
      const { deck, info } = buildCollectionDeck(
        { instances, definitions: [GENERIC_DEF, ...STARTER_SET] },
        "seed-nometa2",
        { format: UNRESTRICTED_FORMAT },
      );
      expect(info.noMetadataExcludedCount).toBe(2);
      expect(
        deck.some(
          (e) => deckEntryDefinitionId(e) === "rich/pending-no-metadata",
        ),
      ).toBe(false);
    });
  });

  it("REGRESSION (review finding #3, MAJOR): two legitimate pending instances sharing the SAME (non-NO_METADATA) definitionId each keep their OWN token reference — the old by-id map silently overwrote one with the other's contractAddress/tokenId", () => {
    const richDef = fakeDefinition("rich/pending-hero-4", "Common");
    const instances = [
      fakeInstance(richDef.id, "aaa", { pending: true }),
      fakeInstance(richDef.id, "bbb", { pending: true }),
    ];
    const { deck } = buildCollectionDeck(
      { instances, definitions: [richDef, ...STARTER_SET] },
      "seed-dup-pending",
      { format: UNRESTRICTED_FORMAT },
    );
    const pendingEntries = deck.filter(
      (e) => typeof e === "object" && e.definitionId === richDef.id,
    ) as { definitionId: string; contractAddress: string; tokenId: string }[];
    expect(pendingEntries).toHaveLength(2);
    const tokenIds = pendingEntries.map((e) => e.tokenId).sort();
    expect(tokenIds).toEqual(["aaa", "bbb"]); // both real refs preserved, neither lost
  });
});

describe("fullCatalogRegistry", () => {
  // A real, currently-published id (committed `generated/based-kids.json`)
  // — stable across a content rebuild since a sparse collection's
  // rarity-generic id never changes shape.
  const PUBLISHED_ID = "based-kids/common-generic";

  it("REGRESSION (review finding #10, MINOR): a published id's definition always wins over a same-id entry in extraDefinitions — extraDefinitions used to be spread LAST into createRegistry's array, so a stale/server-derived definition could silently overwrite the real published one", () => {
    const staleServerDerived = fakeDefinition(PUBLISHED_ID);
    staleServerDerived.name =
      "STALE SERVER-DERIVED DEFINITION — SHOULD NEVER WIN";

    const registry = fullCatalogRegistry([staleServerDerived]);
    const resolved = registry.get(PUBLISHED_ID);

    expect(resolved).toBeDefined();
    expect(resolved!.name).not.toBe(staleServerDerived.name);
  });

  it("still uses extraDefinitions for an id that is NOT in the published set", () => {
    const pendingOnlyDef = fakeDefinition(
      "some-collection/never-published-1234567890abcd",
    );
    const registry = fullCatalogRegistry([pendingOnlyDef]);
    expect(registry.get(pendingOnlyDef.id)).toEqual(pendingOnlyDef);
  });
});
