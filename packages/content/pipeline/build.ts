/**
 * `content:build` — reads `raw/*.json`, runs the PURE `buildContent`
 * (`src/pipeline/buildContent.ts`) against the real registry, and writes
 * `generated/<slug>.json` + `generated/manifest.json`. All the actual
 * classification logic lives in `src/` and is independently unit-tested;
 * this script is a thin, deterministic I/O shell around it — no
 * `Date.now`/`Math.random` anywhere in this file either, per the
 * determinism HARD RULE (a `contentVersion` is passed in, never guessed
 * or timestamped here).
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { COLLECTION_REGISTRY } from "../src/registry/index";
import { buildContent } from "../src/pipeline/buildContent";
import {
  RawSnapshotSchema,
  type RawSnapshot,
} from "../src/pipeline/rawSnapshot";

const CONTENT_VERSION = process.env.GOM_CONTENT_VERSION ?? "0.5.0";

function loadRawSnapshots(rawDir: string): Record<string, RawSnapshot> {
  const snapshots: Record<string, RawSnapshot> = {};
  if (!existsSync(rawDir)) return snapshots;
  for (const file of readdirSync(rawDir)) {
    if (!file.endsWith(".json")) continue;
    const parsed = RawSnapshotSchema.parse(
      JSON.parse(readFileSync(join(rawDir, file), "utf8")),
    );
    snapshots[parsed.collectionSlug] = parsed;
  }
  return snapshots;
}

function main(): void {
  const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const rawDir = join(packageRoot, "raw");
  const observedDir = join(rawDir, "observed");
  const generatedDir = join(packageRoot, "generated");
  mkdirSync(generatedDir, { recursive: true });

  const rawSnapshots = loadRawSnapshots(rawDir);
  // Phase 2c: `raw/observed/<slug>.json` (`content:scan-tokens`) — the
  // union half of `buildContent.ts`'s catalog + observed rule. Absent
  // entirely (no `raw/observed/` dir yet) is fine — every collection
  // just builds from the catalog alone.
  const observedSnapshots = loadRawSnapshots(observedDir);
  const { generatedBySlug, manifest } = buildContent({
    rawSnapshots,
    observedSnapshots,
    registry: COLLECTION_REGISTRY,
    contentVersion: CONTENT_VERSION,
  });

  for (const [slug, definitions] of Object.entries(generatedBySlug)) {
    writeFileSync(
      join(generatedDir, `${slug}.json`),
      JSON.stringify(definitions, null, 2) + "\n",
    );
  }
  writeFileSync(
    join(generatedDir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );

  console.log(`content:build — contentVersion=${CONTENT_VERSION}`);
  for (const [slug, definitions] of Object.entries(generatedBySlug)) {
    const typeCounts = definitions.reduce<Record<string, number>>((acc, d) => {
      acc[d.type] = (acc[d.type] ?? 0) + 1;
      return acc;
    }, {});
    console.log(
      `  ${slug}: ${definitions.length} definition(s) — ${JSON.stringify(typeCounts)}`,
    );
  }
  const registeredWithNoOutput = COLLECTION_REGISTRY.filter(
    (entry) => !(entry.collectionSlug in generatedBySlug),
  ).map((entry) => entry.collectionSlug);
  if (registeredWithNoOutput.length > 0) {
    console.log(
      `  (no raw snapshot / no output for: ${registeredWithNoOutput.join(", ")})`,
    );
  }
}

main();
