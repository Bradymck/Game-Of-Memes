import { describe, expect, it } from "vitest";
import type {
  ArtifactView,
  CardInstanceView,
  GraveyardCardView,
  MinionView,
} from "@gom/engine";
import { createRegistry } from "@gom/content";
import {
  cardImageSrc,
  toArtifactViewModel,
  toGraveyardViewModel,
  toHandCardViewModel,
  toMinionViewModel,
  toRarityKey,
} from "../viewModels";

const registry = createRegistry([
  {
    id: "test/creature",
    name: "Test Creature",
    type: "Creature",
    manaCost: 3,
    attack: 4,
    health: 5,
    keywords: ["Taunt"],
    effects: [],
    rarity: "Epic",
    metadata: { image: "/creature.png", ticker: "$TEST" },
  },
  {
    id: "test/artifact",
    name: "Test Artifact",
    type: "Artifact",
    manaCost: 2,
    durability: 3,
    keywords: [],
    effects: [],
    rarity: "Mythic",
    metadata: { image: "/artifact.png", ticker: "$TEST" },
  },
]);

describe("toRarityKey", () => {
  it("lowercases every rarity", () => {
    expect(toRarityKey("Common")).toBe("common");
    expect(toRarityKey("Mythic")).toBe("mythic");
  });
});

describe("toHandCardViewModel", () => {
  it("pulls name/image/ticker/rarity from the registry, legality flags from the view", () => {
    const card: CardInstanceView = {
      instanceId: "i1",
      definitionId: "test/creature",
      canPlay: true,
      requiresTarget: false,
      manaCost: 3,
      type: "Creature",
    };
    const vm = toHandCardViewModel(card, registry);
    expect(vm).toMatchObject({
      instanceId: "i1",
      name: "Test Creature",
      image: "/api/card-image?id=test%2Fcreature",
      ticker: "$TEST",
      rarity: "epic",
      attack: 4,
      health: 5,
      canPlay: true,
      requiresTarget: false,
    });
  });

  it("prefers canPlayOverride over the view's own canPlay flag when given", () => {
    const card: CardInstanceView = {
      instanceId: "i1",
      definitionId: "test/creature",
      canPlay: true,
      requiresTarget: false,
      manaCost: 3,
      type: "Creature",
    };
    // The view says playable, but the caller supplies an authoritative
    // override saying it isn't (e.g. computed from legalCommands against
    // a board the animation-lagged view doesn't reflect yet) — the
    // override must win.
    expect(toHandCardViewModel(card, registry, false).canPlay).toBe(false);
    expect(toHandCardViewModel(card, registry, true).canPlay).toBe(true);
    expect(toHandCardViewModel(card, registry).canPlay).toBe(true);
  });

  it("falls back to an honest placeholder for an unknown definitionId instead of throwing", () => {
    const card: CardInstanceView = {
      instanceId: "i2",
      definitionId: "does/not-exist",
      canPlay: false,
      requiresTarget: false,
      manaCost: 0,
      type: "Creature",
    };
    const vm = toHandCardViewModel(card, registry);
    expect(vm.name).toBe("Unknown Card");
    expect(vm.rarity).toBe("common");
  });
});

describe("toMinionViewModel", () => {
  it("maps effective stats and keyword/status flags straight through", () => {
    const minion: MinionView = {
      instanceId: "m1",
      definitionId: "test/creature",
      ownerId: "human",
      attack: 6,
      health: 5,
      maxHealth: 5,
      keywords: ["Taunt"],
      canAttack: true,
      attacksRemaining: 1,
      divineShieldActive: false,
      frozen: true,
      silenced: false,
    };
    const vm = toMinionViewModel(minion, registry);
    expect(vm).toMatchObject({
      name: "Test Creature",
      rarity: "epic",
      attack: 6,
      health: 5,
      maxHealth: 5,
      canAttack: true,
      frozen: true,
    });
  });

  it("prefers canAttackOverride over the view's own canAttack flag when given", () => {
    const minion: MinionView = {
      instanceId: "m1",
      definitionId: "test/creature",
      ownerId: "human",
      attack: 6,
      health: 5,
      maxHealth: 5,
      keywords: [],
      canAttack: true,
      attacksRemaining: 1,
      divineShieldActive: false,
      frozen: false,
      silenced: false,
    };
    expect(toMinionViewModel(minion, registry, false).canAttack).toBe(false);
    expect(toMinionViewModel(minion, registry).canAttack).toBe(true);
  });
});

describe("toArtifactViewModel", () => {
  it("carries durabilityRemaining through unchanged", () => {
    const artifact: ArtifactView = {
      instanceId: "a1",
      definitionId: "test/artifact",
      durabilityRemaining: 2,
    };
    const vm = toArtifactViewModel(artifact, registry);
    expect(vm).toMatchObject({ name: "Test Artifact", durabilityRemaining: 2 });
  });
});

describe("toGraveyardViewModel", () => {
  it("resolves name/image for a dead card", () => {
    const card: GraveyardCardView = {
      instanceId: "g1",
      definitionId: "test/creature",
    };
    const vm = toGraveyardViewModel(card, registry);
    expect(vm).toMatchObject({
      name: "Test Creature",
      image: "/api/card-image?id=test%2Fcreature",
    });
  });
});

describe("cardImageSrc", () => {
  it("routes a non-starter (slash-containing) definition id through the /api/card-image proxy", () => {
    expect(
      cardImageSrc("based-kids/common-generic", "/should-not-be-used.png"),
    ).toBe("/api/card-image?id=based-kids%2Fcommon-generic");
  });

  it("uses the local fallback image directly for a starter (no-slash) id", () => {
    expect(cardImageSrc("common-pup", "/placeholder.svg")).toBe(
      "/placeholder.svg",
    );
  });

  it("falls back to the shared placeholder if a starter id's own image is empty", () => {
    expect(cardImageSrc("common-pup", "")).toBe("/placeholder.svg");
  });
});
