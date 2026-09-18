import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EffectPrimitive } from "@gom/engine";
import { CardDefinitionSchema } from "../src/schema";
import { COLLECTION_REGISTRY } from "../src/registry/index";
import { EXCLUDED_DESIGNS } from "../src/registry/exclusions";
import { buildContent } from "../src/pipeline/buildContent";
import { diffContent } from "../src/pipeline/diffContent";
import { verifyContent } from "../src/pipeline/verifyContent";
import { stableStringify } from "../src/pipeline/stableStringify";
import {
  RawSnapshotSchema,
  type RawSnapshot,
} from "../src/pipeline/rawSnapshot";
import { ContentManifestSchema } from "../src/manifest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const RAW_DIR = join(__dirname, "..", "raw");
const OBSERVED_DIR = join(RAW_DIR, "observed");
const GENERATED_DIR = join(__dirname, "..", "generated");
const CONTENT_VERSION = "0.5.0";

function loadRawSnapshotsFrom(dir: string): Record<string, RawSnapshot> {
  const snapshots: Record<string, RawSnapshot> = {};
  if (!existsSync(dir)) return snapshots;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    const parsed = RawSnapshotSchema.parse(
      JSON.parse(readFileSync(join(dir, file), "utf8")),
    );
    snapshots[parsed.collectionSlug] = parsed;
  }
  return snapshots;
}

function loadRealRawSnapshots(): Record<string, RawSnapshot> {
  return loadRawSnapshotsFrom(RAW_DIR);
}

function loadRealObservedSnapshots(): Record<string, RawSnapshot> {
  return loadRawSnapshotsFrom(OBSERVED_DIR);
}

const KNOWN_EFFECT_KINDS: EffectPrimitive["kind"][] = [
  "dealDamage",
  "heal",
  "buff",
  "draw",
  "summon",
  "destroy",
  "silence",
  "freeze",
  "grantKeyword",
  "sequence",
];

describe("buildContent — determinism", () => {
  it("running the build twice on the same real raw+observed snapshots yields byte-identical output", () => {
    const rawSnapshots = loadRealRawSnapshots();
    const observedSnapshots = loadRealObservedSnapshots();
    const first = buildContent({
      rawSnapshots,
      observedSnapshots,
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    const second = buildContent({
      rawSnapshots,
      observedSnapshots,
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    expect(stableStringify(first)).toBe(stableStringify(second));
  });

  it("is insensitive to raw sample array order (same designs collapse the same way regardless of input order)", () => {
    const rawSnapshots = loadRealRawSnapshots();
    const reversed: Record<string, RawSnapshot> = Object.fromEntries(
      Object.entries(rawSnapshots).map(([slug, snap]) => [
        slug,
        { ...snap, samples: [...snap.samples].reverse() },
      ]),
    );
    const a = buildContent({
      rawSnapshots,
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    const b = buildContent({
      rawSnapshots: reversed,
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    expect(stableStringify(a.generatedBySlug)).toBe(
      stableStringify(b.generatedBySlug),
    );
  });

  it("produces zero definitions for a registry entry with no matching raw snapshot", () => {
    const result = buildContent({
      rawSnapshots: {},
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    expect(result.generatedBySlug).toEqual({});
    expect(result.manifest.designs).toEqual({});
  });
});

describe("buildContent — catalog ∪ observed union (Phase 2c)", () => {
  const RICH_SLUG = "union-test-rich";
  function richEntry() {
    return {
      collectionSlug: RICH_SLUG,
      contractAddress: "0x4444444444444444444444444444444444444444",
      chainId: 8453 as const,
      displayName: "Union Test Rich",
      policy: "allowlisted" as const,
      richTraitKeys: ["game"],
      traitMappingRules: [],
      reviewedBy: "content-team",
      reviewedAt: "2026-09-17",
    };
  }

  it("a design present ONLY in observed (a catalog republish gap) still becomes a real published definition", () => {
    const catalog: RawSnapshot = {
      collectionSlug: RICH_SLUG,
      contractAddress: richEntry().contractAddress,
      chainId: 8453,
      source: "live",
      samples: [
        {
          id: "aaaaaaaaaaaaaaaaaaaaaaaa",
          name: "Active Design",
          rarity: "Common",
          traits: [{ key: "game", value: "sonic" }],
        },
      ],
    };
    const observed: RawSnapshot = {
      collectionSlug: RICH_SLUG,
      contractAddress: richEntry().contractAddress,
      chainId: 8453,
      source: "observed",
      samples: [
        {
          id: "bbbbbbbbbbbbbbbbbbbbbbbb",
          name: "Retired Design",
          rarity: "Rare",
          traits: [{ key: "game", value: "mario" }],
        },
      ],
    };
    const { generatedBySlug } = buildContent({
      rawSnapshots: { [RICH_SLUG]: catalog },
      observedSnapshots: { [RICH_SLUG]: observed },
      registry: [richEntry()],
      contentVersion: CONTENT_VERSION,
    });
    const ids = generatedBySlug[RICH_SLUG]!.map((d) => d.id).sort();
    expect(ids).toEqual([
      `${RICH_SLUG}/mario-bbbbbbbbbbbbbbbbbbbbbbbb`,
      `${RICH_SLUG}/sonic-aaaaaaaaaaaaaaaaaaaaaaaa`,
    ]);
  });

  it("observed wins on a conflicting name/imageUrl for the SAME computedMetadataId", () => {
    const sharedId = "cccccccccccccccccccccccc";
    const catalog: RawSnapshot = {
      collectionSlug: RICH_SLUG,
      contractAddress: richEntry().contractAddress,
      chainId: 8453,
      source: "live",
      samples: [
        {
          id: sharedId,
          name: "Stale Catalog Name",
          imageUrl: "https://img.example/stale.png",
          rarity: "Common",
          traits: [{ key: "game", value: "sonic" }],
        },
      ],
    };
    const observed: RawSnapshot = {
      collectionSlug: RICH_SLUG,
      contractAddress: richEntry().contractAddress,
      chainId: 8453,
      source: "observed",
      samples: [
        {
          id: sharedId,
          name: "Fresh Observed Name",
          imageUrl: "https://img.example/fresh.png",
          rarity: "Common",
          traits: [{ key: "game", value: "sonic" }],
        },
      ],
    };
    const { generatedBySlug } = buildContent({
      rawSnapshots: { [RICH_SLUG]: catalog },
      observedSnapshots: { [RICH_SLUG]: observed },
      registry: [richEntry()],
      contentVersion: CONTENT_VERSION,
    });
    const definitions = generatedBySlug[RICH_SLUG]!;
    expect(definitions).toHaveLength(1);
    expect(definitions[0]!.metadata.image).toBe(
      "https://img.example/fresh.png",
    );
  });

  it("every rich sample is unconditionally its own definition — no collision/grouping logic needed even when many designs share one richTraitKeys value", () => {
    // The real `mythic-y2kgames` shape: many distinct designs, few
    // distinct `game` values. Identity is `computedMetadataId` now, so
    // there is nothing left to disambiguate.
    const catalog: RawSnapshot = {
      collectionSlug: RICH_SLUG,
      contractAddress: richEntry().contractAddress,
      chainId: 8453,
      source: "live",
      samples: [
        {
          id: "1111aaaaaaaaaaaaaaaaaaaa",
          name: "Sonic A",
          rarity: "Common",
          traits: [{ key: "game", value: "sonic" }],
        },
        {
          id: "2222bbbbbbbbbbbbbbbbbbbb",
          name: "Sonic B",
          rarity: "Rare",
          traits: [{ key: "game", value: "sonic" }],
        },
      ],
    };
    const { generatedBySlug } = buildContent({
      rawSnapshots: { [RICH_SLUG]: catalog },
      registry: [richEntry()],
      contentVersion: CONTENT_VERSION,
    });
    const ids = generatedBySlug[RICH_SLUG]!.map((d) => d.id).sort();
    expect(ids).toEqual([
      `${RICH_SLUG}/sonic-1111aaaaaaaaaaaaaaaaaaaa`,
      `${RICH_SLUG}/sonic-2222bbbbbbbbbbbbbbbbbbbb`,
    ]);
  });
});

describe("buildContent — registry exclusions (identity separation)", () => {
  it("an excluded design (by id) never appears in generatedBySlug or manifest.designs", () => {
    const excluded = EXCLUDED_DESIGNS[0];
    expect(excluded).toBeDefined();
    if (!excluded) return;

    const entry = COLLECTION_REGISTRY.find(
      (e) => e.collectionSlug === excluded.collectionSlug,
    )!;
    const catalog: RawSnapshot = {
      collectionSlug: excluded.collectionSlug,
      contractAddress: entry.contractAddress,
      chainId: 8453,
      source: "live",
      samples: [
        {
          id: excluded.computedMetadataId,
          name: "Should Never Appear",
          rarity: "Common",
          traits: [{ key: "name", value: "irrelevant" }],
        },
      ],
    };
    const { generatedBySlug, manifest } = buildContent({
      rawSnapshots: { [excluded.collectionSlug]: catalog },
      registry: [entry],
      contentVersion: CONTENT_VERSION,
    });
    expect(generatedBySlug[excluded.collectionSlug] ?? []).toEqual([]);
    for (const id of Object.keys(manifest.designs)) {
      expect(id).not.toContain(excluded.computedMetadataId.slice(0, 8));
    }
  });
});

describe("real generated content (committed generated/*.json)", () => {
  const rawSnapshots = loadRealRawSnapshots();
  const observedSnapshots = loadRealObservedSnapshots();
  const { generatedBySlug, manifest } = buildContent({
    rawSnapshots,
    observedSnapshots,
    registry: COLLECTION_REGISTRY,
    contentVersion: CONTENT_VERSION,
  });

  it("every generated definition parses against CardDefinitionSchema and uses only engine vocabulary", () => {
    function walkVocabulary(effect: EffectPrimitive) {
      expect(KNOWN_EFFECT_KINDS).toContain(effect.kind);
      if (effect.kind === "sequence") {
        for (const inner of effect.effects) walkVocabulary(inner);
      }
    }

    let totalDefinitions = 0;
    for (const definitions of Object.values(generatedBySlug)) {
      for (const definition of definitions) {
        totalDefinitions++;
        expect(() => CardDefinitionSchema.parse(definition)).not.toThrow();
        for (const binding of definition.effects)
          walkVocabulary(binding.effect);
      }
    }
    expect(totalDefinitions).toBeGreaterThan(0);
  });

  it("no generated definition's id is one of the permanently excluded designs", () => {
    // Checks the FULL computedMetadataId, never just its 8-char prefix —
    // a real, unrelated design created in the same vendor batch/second as
    // an excluded one legitimately shares that prefix (verified live:
    // `vibe-most-wanted` has exactly this case) without being the
    // excluded design at all.
    for (const definitions of Object.values(generatedBySlug)) {
      for (const definition of definitions) {
        for (const excluded of EXCLUDED_DESIGNS) {
          expect(definition.id).not.toContain(excluded.computedMetadataId);
        }
      }
    }
  });

  it("the freshly-rebuilt content matches what's actually committed to generated/*.json", () => {
    for (const [slug, definitions] of Object.entries(generatedBySlug)) {
      const committed = JSON.parse(
        readFileSync(join(GENERATED_DIR, `${slug}.json`), "utf8"),
      );
      expect(definitions).toEqual(committed);
    }
    const committedManifest = ContentManifestSchema.parse(
      JSON.parse(readFileSync(join(GENERATED_DIR, "manifest.json"), "utf8")),
    );
    // Compare everything except `publishedAt`, which `publish.ts` (not
    // `build.ts`) stamps and this rebuild never sets.
    const { publishedAt: _publishedAt, ...committedRest } = committedManifest;
    expect(manifest).toEqual(committedRest);
  });

  it("passes verifyContent (schema + vocabulary + lexicon safety + in-memory determinism)", () => {
    const result = verifyContent({
      generatedBySlug,
      registry: COLLECTION_REGISTRY,
      rawSnapshots,
      observedSnapshots,
      contentVersion: CONTENT_VERSION,
    });
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
  });
});

describe("verifyContent — catches real problems", () => {
  it("flags a definition with an unknown effect kind even if it bypassed classify()", () => {
    const rawSnapshots = loadRealRawSnapshots();
    const built = buildContent({
      rawSnapshots,
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    const slug = Object.keys(built.generatedBySlug)[0]!;
    const tampered = {
      ...built.generatedBySlug,
      [slug]: [
        {
          ...built.generatedBySlug[slug]![0]!,
          effects: [
            {
              trigger: { kind: "battlecry" },
              effect: { kind: "teleport", selector: { kind: "chosen" } },
            },
          ],
        },
      ],
    };
    const result = verifyContent({
      generatedBySlug: tampered as never,
      registry: COLLECTION_REGISTRY,
      rawSnapshots,
      contentVersion: CONTENT_VERSION,
    });
    expect(result.ok).toBe(false);
    expect(
      result.issues.some(
        (i) => i.scope === "schema" || i.scope === "vocabulary",
      ),
    ).toBe(true);
  });

  it("flags a registry lexicon rule containing unsanitized-looking characters", () => {
    const rawSnapshots = loadRealRawSnapshots();
    const hostileRegistry = [
      {
        ...COLLECTION_REGISTRY[0]!,
        traitMappingRules: [
          {
            traitKey: "crime",
            traitValue: "<script>evil</script>",
            keyword: "Charge" as const,
          },
        ],
      },
    ];
    const result = verifyContent({
      generatedBySlug: {},
      registry: hostileRegistry,
      rawSnapshots,
      contentVersion: CONTENT_VERSION,
    });
    expect(result.issues.some((i) => i.scope === "lexicon")).toBe(true);
  });
});

describe("diffContent", () => {
  it("reports brand-new ids as additive (added), not review-required", () => {
    const result = diffContent(
      [],
      [{ ...COLLECTION_REGISTRY[0]!, id: "x/y" } as never],
    );
    expect(result.added).toEqual(["x/y"]);
    expect(result.changed).toEqual([]);
  });

  it("flags a stat/type change on an existing id as review-required", () => {
    const rawSnapshots = loadRealRawSnapshots();
    const built = buildContent({
      rawSnapshots,
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    const slug = Object.keys(built.generatedBySlug)[0]!;
    const original = built.generatedBySlug[slug]![0]!;
    const changed = { ...original, manaCost: original.manaCost + 5 };
    const result = diffContent([original], [changed]);
    expect(result.added).toEqual([]);
    expect(result.changed).toHaveLength(1);
    expect(result.changed[0]!.reason).toContain("manaCost");
  });

  it("reports a removed id", () => {
    const rawSnapshots = loadRealRawSnapshots();
    const built = buildContent({
      rawSnapshots,
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    const slug = Object.keys(built.generatedBySlug)[0]!;
    const original = built.generatedBySlug[slug]!;
    const result = diffContent(original, []);
    expect(result.removed).toEqual(original.map((d) => d.id).sort());
  });

  it("no-op diff of identical sets reports nothing", () => {
    const rawSnapshots = loadRealRawSnapshots();
    const built = buildContent({
      rawSnapshots,
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    const slug = Object.keys(built.generatedBySlug)[0]!;
    const definitions = built.generatedBySlug[slug]!;
    const result = diffContent(definitions, definitions);
    expect(result).toEqual({ added: [], removed: [], changed: [] });
  });
});
