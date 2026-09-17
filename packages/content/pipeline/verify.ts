/**
 * `content:verify` — the full verify step per the plan's pipeline
 * section: "zod-validate all, vocabulary check against engine unions,
 * lexicon safety scan for injection patterns, determinism check by
 * rebuilding into a temp dir and diffing." The schema/vocabulary/lexicon
 * checks and one in-memory determinism re-run are `verifyContent`'s job
 * (`src/pipeline/verifyContent.ts`, independently unit-tested); this
 * script ADDITIONALLY does the literal "temp dir" rebuild: runs
 * `buildContent` again, writes it to a fresh `os.tmpdir()` directory, and
 * byte-diffs every file against the committed `generated/` directory —
 * catching a difference not just in the classified DATA (what
 * `verifyContent`'s in-memory check already covers) but in the actual
 * committed JSON serialization itself (key order, trailing newline,
 * `JSON.stringify` spacing).
 */
import {
  readFileSync,
  readdirSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { COLLECTION_REGISTRY } from "../src/registry/index";
import { buildContent } from "../src/pipeline/buildContent";
import { verifyContent } from "../src/pipeline/verifyContent";
import { stableStringify } from "../src/pipeline/stableStringify";
import {
  RawSnapshotSchema,
  type RawSnapshot,
} from "../src/pipeline/rawSnapshot";
import { ContentManifestSchema } from "../src/manifest";

const CONTENT_VERSION = process.env.GOM_CONTENT_VERSION ?? "0.2.0";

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

function loadGeneratedFiles(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  if (!existsSync(dir)) return files;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    files[file] = readFileSync(join(dir, file), "utf8");
  }
  return files;
}

function main(): void {
  const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const rawDir = join(packageRoot, "raw");
  const generatedDir = join(packageRoot, "generated");

  const rawSnapshots = loadRawSnapshots(rawDir);
  const generatedBySlug: Record<
    string,
    ReturnType<typeof buildContent>["generatedBySlug"][string]
  > = {};
  for (const file of existsSync(generatedDir)
    ? readdirSync(generatedDir)
    : []) {
    if (!file.endsWith(".json") || file === "manifest.json") continue;
    generatedBySlug[file.replace(/\.json$/, "")] = JSON.parse(
      readFileSync(join(generatedDir, file), "utf8"),
    );
  }
  const manifestPath = join(generatedDir, "manifest.json");
  if (existsSync(manifestPath)) {
    ContentManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  }

  const result = verifyContent({
    generatedBySlug,
    registry: COLLECTION_REGISTRY,
    rawSnapshots,
    contentVersion: CONTENT_VERSION,
  });

  let ok = result.ok;
  if (!result.ok) {
    console.error("verifyContent issues:");
    for (const issue of result.issues) {
      console.error(
        `  [${issue.scope}]${issue.id ? ` ${issue.id}:` : ""} ${issue.message}`,
      );
    }
  }

  // Literal "temp dir" determinism check: rebuild to a fresh directory and
  // byte-diff every committed generated/*.json against it.
  const tmpDir = mkdtempSync(join(tmpdir(), "gom-content-verify-"));
  try {
    const rebuilt = buildContent({
      rawSnapshots,
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    mkdirSync(tmpDir, { recursive: true });
    for (const [slug, definitions] of Object.entries(rebuilt.generatedBySlug)) {
      writeFileSync(
        join(tmpDir, `${slug}.json`),
        JSON.stringify(definitions, null, 2) + "\n",
      );
    }
    writeFileSync(
      join(tmpDir, "manifest.json"),
      JSON.stringify(rebuilt.manifest, null, 2) + "\n",
    );

    const committed = loadGeneratedFiles(generatedDir);
    const rebuiltFiles = loadGeneratedFiles(tmpDir);
    const allFiles = new Set([
      ...Object.keys(committed),
      ...Object.keys(rebuiltFiles),
    ]);
    for (const file of allFiles) {
      if (committed[file] === rebuiltFiles[file]) continue;
      // `manifest.json`'s `publishedAt` is the ONE field `pipeline/
      // publish.ts` is allowed to stamp with the real clock (per the
      // determinism HARD RULE's own carve-out) — a fresh `buildContent`
      // rebuild never sets it, so a PUBLISHED manifest legitimately
      // byte-differs from an unpublished rebuild by exactly that one
      // field. Compare structurally with `publishedAt` excluded on both
      // sides rather than raw bytes for `manifest.json` specifically, so
      // `content:verify` stays safely re-runnable after `content:publish`
      // — every other file (every collection's own `<slug>.json`, which
      // never contains a timestamp) still gets the strict byte comparison.
      if (file === "manifest.json" && committed[file] && rebuiltFiles[file]) {
        const { publishedAt: _c, ...committedRest } = JSON.parse(
          committed[file],
        ) as Record<string, unknown>;
        const { publishedAt: _r, ...rebuiltRest } = JSON.parse(
          rebuiltFiles[file],
        ) as Record<string, unknown>;
        if (stableStringify(committedRest) === stableStringify(rebuiltRest)) {
          continue;
        }
      }
      ok = false;
      console.error(
        `determinism: ${file} differs between committed generated/ and a fresh rebuild in ${tmpDir}`,
      );
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(ok ? "content:verify — OK" : "content:verify — FAILED");
  if (!ok) process.exitCode = 1;
}

main();
