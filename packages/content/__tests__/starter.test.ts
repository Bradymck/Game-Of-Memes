import { describe, expect, it } from "vitest";
import { createRng, fisherYates } from "@gom/engine";
import { CardDefinitionSchema } from "../src/schema";
import { createRegistry } from "../src/registry";
import { STARTER_SET } from "../src/starter";
import { validateDeck } from "../src/validateDeck";

describe("STARTER_SET", () => {
  it("has 41 definitions spanning all three types and all five rarities", () => {
    expect(STARTER_SET).toHaveLength(41);

    const types = new Set(STARTER_SET.map((d) => d.type));
    expect(types).toEqual(new Set(["Creature", "Spell", "Artifact"]));

    const rarities = new Set(STARTER_SET.map((d) => d.rarity));
    expect(rarities).toEqual(
      new Set(["Common", "Rare", "Epic", "Legendary", "Mythic"]),
    );
  });

  it("has a unique id and a human-readable name distinct from its id for every card", () => {
    const ids = new Set(STARTER_SET.map((d) => d.id));
    expect(ids.size).toBe(STARTER_SET.length);

    for (const def of STARTER_SET) {
      expect(def.name).not.toBe(def.id);
      expect(def.name.length).toBeGreaterThan(0);
    }
  });

  it("points every card's image at the shared placeholder asset", () => {
    for (const def of STARTER_SET) {
      expect(def.metadata.image).toBe("/placeholder.svg");
    }
  });

  it("includes at least one Taunt creature at low rarity", () => {
    const commonTaunt = STARTER_SET.find(
      (d) =>
        d.type === "Creature" &&
        d.rarity === "Common" &&
        d.keywords.includes("Taunt"),
    );
    expect(commonTaunt).toBeDefined();
  });

  it("every starter definition resolves through its own registry", () => {
    const registry = createRegistry(STARTER_SET);
    for (const def of STARTER_SET) {
      expect(registry.has(def.id)).toBe(true);
      expect(registry.get(def.id)).toEqual(def);
    }
  });

  it("every starter definition validates against CardDefinitionSchema", () => {
    for (const def of STARTER_SET) {
      expect(() => CardDefinitionSchema.parse(def)).not.toThrow();
    }
  });

  it("a seeded 30-card sample of the starter set validates as a legal deck", () => {
    function capFor(rarity: string): number {
      return rarity === "Legendary" || rarity === "Mythic" ? 1 : 2;
    }

    const pool: string[] = [];
    for (const def of STARTER_SET) {
      for (let i = 0; i < capFor(def.rarity); i++) pool.push(def.id);
    }

    const rng = createRng("starter-deck-sample-seed", 0);
    const deck = fisherYates(pool, rng).slice(0, 30);

    const registry = createRegistry(STARTER_SET);
    expect(validateDeck(deck, registry)).toEqual({ ok: true });
  });
});
