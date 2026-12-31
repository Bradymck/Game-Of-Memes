import { describe, expect, it } from "vitest";
import {
  contentFromStoredSnapshot,
  loadPublishedContent,
  type StoredContentSnapshot,
} from "../src/publishedContent";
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

// Finding 5 (Phase 6 review): `gom_content_versions` now stores a full
// `{manifest, definitions}` snapshot (via `content:register-version`), not
// just a version + checksum — this is the read side, proving a registry
// rebuilt from that STORED shape reproduces the live one exactly, and
// survives a real JSON round trip (standing in for "read back out of a
// jsonb column", not just an in-memory object reference).
describe("contentFromStoredSnapshot", () => {
  function currentSnapshot(): StoredContentSnapshot {
    const content = loadPublishedContent();
    // JSON round-trip: proves this doesn't rely on object identity or a
    // richer-than-JSON shape (Dates, Maps, etc.) surviving — exactly what
    // a real jsonb column read back over PostgREST would hand back.
    return JSON.parse(
      JSON.stringify({
        manifest: content.manifest,
        definitions: content.definitions,
      }),
    ) as StoredContentSnapshot;
  }

  it("rebuilds the exact same contentVersion, definition count, and definitions as the live loader", () => {
    const live = loadPublishedContent();
    const rebuilt = contentFromStoredSnapshot(currentSnapshot());

    expect(rebuilt.contentVersion).toBe(live.contentVersion);
    expect(rebuilt.definitions.length).toBe(live.definitions.length);
    for (const definition of live.definitions) {
      expect(rebuilt.registry.has(definition.id)).toBe(true);
      expect(rebuilt.registry.get(definition.id)).toEqual(definition);
    }
  });

  it("is independent of whatever loadPublishedContent() currently returns — a stored snapshot from a DIFFERENT (older/smaller) content set still resolves its own ids correctly", () => {
    const oldSnapshot: StoredContentSnapshot = {
      manifest: {
        contentVersion: "0.1.0-fixture",
        collections: {},
        designs: {},
      },
      definitions: STARTER_SET.slice(0, 3),
    };

    const rebuilt = contentFromStoredSnapshot(oldSnapshot);
    expect(rebuilt.contentVersion).toBe("0.1.0-fixture");
    expect(rebuilt.definitions).toHaveLength(3);
    for (const def of STARTER_SET.slice(0, 3)) {
      expect(rebuilt.registry.has(def.id)).toBe(true);
    }
    // A definition NOT in this smaller snapshot is correctly absent —
    // proves this isn't secretly falling back to the live loader.
    const missing = STARTER_SET.find(
      (d) => !STARTER_SET.slice(0, 3).some((s) => s.id === d.id),
    );
    if (missing) expect(rebuilt.registry.has(missing.id)).toBe(false);
  });

  it("throws on a malformed stored definition rather than silently building a broken registry", () => {
    const badSnapshot = {
      manifest: { contentVersion: "bad", collections: {}, designs: {} },
      definitions: [{ id: "broken", type: "NotARealType" }],
    } as unknown as StoredContentSnapshot;

    expect(() => contentFromStoredSnapshot(badSnapshot)).toThrow();
  });
});
