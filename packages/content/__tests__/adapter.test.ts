import { describe, expect, it } from "vitest";
import {
  adaptLegacyCards,
  legacyDefinitionId,
  type LegacyCard,
} from "../src/adapters/legacyCards";
import { CardDefinitionSchema, CardInstanceSchema } from "../src/schema";
import { baseStatsForRarity } from "../src/baseStats";

function legacyCard(overrides: Partial<LegacyCard> = {}): LegacyCard {
  return {
    id: "0xabc-1",
    name: "Based Kid #1",
    image: "https://nftstorage.link/ipfs/abc/1.png",
    rarity: "epic",
    attack: 4,
    health: 5,
    mana: 4,
    ticker: "$BASED",
    contractAddress: "0xabc",
    tokenId: "1",
    ...overrides,
  };
}

describe("adaptLegacyCards", () => {
  it("maps a single card into one Creature definition and one instance", () => {
    const { definitions, instances } = adaptLegacyCards([legacyCard()]);

    expect(definitions).toHaveLength(1);
    expect(instances).toHaveLength(1);

    const def = definitions[0]!;
    expect(def.id).toBe("legacy/0xabc-1");
    expect(def.type).toBe("Creature");
    expect(def.manaCost).toBe(4);
    expect(def.attack).toBe(4);
    expect(def.health).toBe(5);
    expect(def.keywords).toEqual([]);
    expect(def.effects).toEqual([]);
    expect(def.rarity).toBe("Epic");
    expect(def.metadata).toEqual({
      image: "https://nftstorage.link/ipfs/abc/1.png",
      ticker: "$BASED",
    });
    // Every definition produced by the adapter must satisfy the same
    // schema the real content pipeline validates against.
    expect(() => CardDefinitionSchema.parse(def)).not.toThrow();

    const instance = instances[0]!;
    expect(instance.contractAddress).toBe("0xabc");
    expect(instance.chainId).toBe(8453);
    expect(instance.tokenId).toBe("1");
    expect(instance.definitionId).toBe("legacy/0xabc-1");
    expect(instance.instanceArt).toEqual({
      image: "https://nftstorage.link/ipfs/abc/1.png",
      name: "Based Kid #1",
    });
    expect(() => CardInstanceSchema.parse(instance)).not.toThrow();
  });

  it("keys definitions by legacyDefinitionId(contract, tokenId)", () => {
    const { definitions } = adaptLegacyCards([
      legacyCard({ contractAddress: "0xdef", tokenId: "99" }),
    ]);
    expect(definitions[0]!.id).toBe(legacyDefinitionId("0xdef", "99"));
  });

  it("maps all five rarity strings case-insensitively, defaulting unknowns to Common", () => {
    const { definitions } = adaptLegacyCards([
      legacyCard({ contractAddress: "0x1", tokenId: "1", rarity: "common" }),
      legacyCard({ contractAddress: "0x1", tokenId: "2", rarity: "RARE" }),
      legacyCard({ contractAddress: "0x1", tokenId: "3", rarity: "Epic" }),
      legacyCard({ contractAddress: "0x1", tokenId: "4", rarity: "legendary" }),
      legacyCard({ contractAddress: "0x1", tokenId: "5", rarity: "mythic" }),
      legacyCard({
        contractAddress: "0x1",
        tokenId: "6",
        rarity: "unknown-tier",
      }),
    ]);
    expect(definitions.map((d) => d.rarity)).toEqual([
      "Common",
      "Rare",
      "Epic",
      "Legendary",
      "Mythic",
      "Common",
    ]);
  });

  it("a Mythic card stays Mythic end to end — rarity label AND rarity-correct stats, never clobbered back to a 1/1/1 fallback", () => {
    // Regression for the bug in api/cards/route.ts: the OLD market-derived
    // fallback table had no "mythic" key, so `rarityStats[card.rarity] ||
    // rarityStats.common` silently fell back to 1/1/1 for every mythic
    // card. The fixed route now computes stats via
    // `baseStatsForRarity("Creature", rarityFromOnChainValue(...))` BEFORE
    // calling this adapter — this test proves the adapter (the boundary
    // `/api/cards` actually calls) passes those correct values straight
    // through rather than re-deriving or clobbering them.
    const mythicStats = baseStatsForRarity("Creature", "Mythic");
    const { definitions } = adaptLegacyCards([
      legacyCard({
        contractAddress: "0xmythic",
        tokenId: "1",
        rarity: "mythic",
        attack: mythicStats.attack!,
        health: mythicStats.health!,
        mana: mythicStats.manaCost,
      }),
    ]);

    const def = definitions[0]!;
    expect(def.rarity).toBe("Mythic");
    expect(def.attack).toBe(mythicStats.attack);
    expect(def.health).toBe(mythicStats.health);
    expect(def.manaCost).toBe(mythicStats.manaCost);
    expect(def.attack).not.toBe(1);
    expect(def.health).not.toBe(1);
  });

  it("produces one instance per input card even when definitions collapse", () => {
    // Same contract+tokenId twice (e.g. re-fetched) collapses to one
    // definition but still one instance per input row.
    const card = legacyCard();
    const { definitions, instances } = adaptLegacyCards([card, card]);
    expect(definitions).toHaveLength(1);
    expect(instances).toHaveLength(2);
  });

  it("never emits keywords or effects (old read path carried neither)", () => {
    const { definitions } = adaptLegacyCards([
      legacyCard({ contractAddress: "0x2", tokenId: "1" }),
      legacyCard({ contractAddress: "0x2", tokenId: "2", rarity: "legendary" }),
    ]);
    for (const def of definitions) {
      expect(def.keywords).toEqual([]);
      expect(def.effects).toEqual([]);
    }
  });

  describe("schema validation drops malformed rows instead of trusting LegacyCard's compile-time types", () => {
    it("drops a row whose mana is a string instead of a number, and reports why", () => {
      const bad = legacyCard({
        contractAddress: "0xbad",
        tokenId: "1",
        mana: "3" as unknown as number,
      });
      const { definitions, instances, dropped } = adaptLegacyCards([bad]);

      expect(definitions).toHaveLength(0);
      expect(instances).toHaveLength(0);
      expect(dropped).toHaveLength(1);
      expect(dropped[0]!.card).toBe(bad);
      expect(dropped[0]!.reason).toContain("invalid definition");
      expect(dropped[0]!.reason).toContain("manaCost");
    });

    it("drops a row whose image is null instead of a string, and reports why", () => {
      const bad = legacyCard({
        contractAddress: "0xbad",
        tokenId: "2",
        image: null as unknown as string,
      });
      const { definitions, dropped } = adaptLegacyCards([bad]);

      expect(definitions).toHaveLength(0);
      expect(dropped).toHaveLength(1);
      expect(dropped[0]!.reason).toContain("invalid definition");
    });

    it("does NOT drop an unrecognized rarity string — it defaults to Common per mapRarity's existing leniency", () => {
      const card = legacyCard({
        contractAddress: "0xok",
        tokenId: "1",
        rarity: "ultra",
      });
      const { definitions, dropped } = adaptLegacyCards([card]);

      expect(dropped).toHaveLength(0);
      expect(definitions[0]!.rarity).toBe("Common");
    });

    it("does NOT drop a legitimate attack of 0 (a valid nonnegative stat, not a falsy bug)", () => {
      const card = legacyCard({
        contractAddress: "0xok",
        tokenId: "2",
        attack: 0,
      });
      const { definitions, dropped } = adaptLegacyCards([card]);

      expect(dropped).toHaveLength(0);
      expect(definitions[0]!.attack).toBe(0);
    });

    it("only drops the one malformed row out of a larger batch, keeping the rest", () => {
      const good1 = legacyCard({ contractAddress: "0xgood", tokenId: "1" });
      const bad = legacyCard({
        contractAddress: "0xbad",
        tokenId: "1",
        mana: "not-a-number" as unknown as number,
      });
      const good2 = legacyCard({ contractAddress: "0xgood", tokenId: "2" });

      const { definitions, instances, dropped } = adaptLegacyCards([
        good1,
        bad,
        good2,
      ]);

      expect(definitions).toHaveLength(2);
      expect(instances).toHaveLength(2);
      expect(dropped).toHaveLength(1);
      expect(dropped[0]!.card).toBe(bad);
    });

    it("drops a row whose INSTANCE fails validation even though its definition is fine", () => {
      // An empty tokenId fails `CardInstanceSchema`'s `z.string().min(1)`,
      // but the definition doesn't reference `tokenId` directly (only via
      // `legacyDefinitionId`, which still produces a valid non-empty `id`)
      // — so this is a genuine "definition ok, instance not" case, proving
      // the instance is validated independently, not just piggybacking on
      // the definition check.
      const bad = legacyCard({ contractAddress: "0xbad", tokenId: "" });
      const { definitions, instances, dropped } = adaptLegacyCards([bad]);

      expect(definitions).toHaveLength(1);
      expect(instances).toHaveLength(0);
      expect(dropped).toHaveLength(1);
      expect(dropped[0]!.reason).toContain("invalid instance");
    });
  });

  it("stamps a default legacy contentVersion, overridable by the caller", () => {
    const { instances: defaultVersion } = adaptLegacyCards([legacyCard()]);
    expect(defaultVersion[0]!.contentVersion).toBe("0.0.0-legacy");

    const { instances: pinned } = adaptLegacyCards(
      [legacyCard()],
      "2026.09.17",
    );
    expect(pinned[0]!.contentVersion).toBe("2026.09.17");
  });
});
