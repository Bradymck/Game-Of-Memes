import { describe, expect, it } from "vitest";
import {
  adaptLegacyCards,
  legacyDefinitionId,
  type LegacyCard,
} from "../src/adapters/legacyCards";
import { CardDefinitionSchema, CardInstanceSchema } from "../src/schema";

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
