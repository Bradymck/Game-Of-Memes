import { describe, expect, it } from "vitest";
import { loadPublishedContent } from "../src/publishedContent";
import { STARTER_SET } from "../src/starter";
import { COLLECTION_REGISTRY } from "../src/registry/index";

describe("loadPublishedContent", () => {
  it("returns the manifest's own contentVersion", () => {
    const content = loadPublishedContent();
    expect(content.contentVersion).toBe(content.manifest.contentVersion);
    expect(content.contentVersion.length).toBeGreaterThan(0);
  });

  it("includes every generated collection's definitions plus the starter set", () => {
    const content = loadPublishedContent();
    const manifestDesignCount = Object.keys(content.manifest.designs).length;
    // Every manifest design entry corresponds to exactly one generated
    // definition, so the generated portion of `definitions` is exactly
    // `manifestDesignCount` long; the rest is the starter set.
    expect(content.definitions.length).toBe(
      manifestDesignCount + STARTER_SET.length,
    );
    for (const starterDef of STARTER_SET) {
      expect(content.definitions.some((d) => d.id === starterDef.id)).toBe(
        true,
      );
    }
  });

  it("builds a registry that resolves every definition it returned", () => {
    const content = loadPublishedContent();
    for (const definition of content.definitions) {
      expect(content.registry.has(definition.id)).toBe(true);
      expect(content.registry.get(definition.id)).toEqual(definition);
    }
  });

  it("covers every classifiable collection in the registry with a manifest entry", () => {
    const content = loadPublishedContent();
    for (const entry of COLLECTION_REGISTRY) {
      expect(content.manifest.collections[entry.collectionSlug]).toBeDefined();
    }
  });

  it("is memoized across calls (same object identity)", () => {
    expect(loadPublishedContent()).toBe(loadPublishedContent());
  });

  it("every generated definition parses as a valid CardDefinition", () => {
    // Implicit: loadPublishedContent() itself throws on a malformed
    // definition (parseCardDefinition), so simply calling it again here
    // and asserting on shape is the regression check for that guarantee.
    const content = loadPublishedContent();
    for (const definition of content.definitions) {
      expect(definition.id.length).toBeGreaterThan(0);
      expect(definition.name.length).toBeGreaterThan(0);
      expect(["Creature", "Spell", "Artifact"]).toContain(definition.type);
    }
  });
});
