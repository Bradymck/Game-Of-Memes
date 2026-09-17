/**
 * `pnpm --filter @gom/content exec tsx pipeline/diff.ts -- --against <dir>`
 * — compares the CURRENT `generated/*.json` against a previous published
 * snapshot directory (defaults to itself, i.e. a no-op diff, when
 * `--against` is omitted — useful for confirming the diff plumbing works
 * without a prior version to compare against yet, which is this stage's
 * actual situation: content version 0.1.0 is the first ever published).
 * Prints a per-collection report; exits non-zero if any `changed` entries
 * exist (review-required) so this can gate a CI step later.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CardDefinition } from "@gom/engine";

import { diffContent } from "../src/pipeline/diffContent";

function loadGeneratedDir(dir: string): Record<string, CardDefinition[]> {
  const bySlug: Record<string, CardDefinition[]> = {};
  if (!existsSync(dir)) return bySlug;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json") || file === "manifest.json") continue;
    const slug = file.replace(/\.json$/, "");
    bySlug[slug] = JSON.parse(readFileSync(join(dir, file), "utf8"));
  }
  return bySlug;
}

function main(): void {
  const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const currentDir = join(packageRoot, "generated");

  const args = process.argv.slice(2);
  const againstIndex = args.indexOf("--against");
  const againstDir = againstIndex >= 0 ? args[againstIndex + 1] : currentDir;

  const current = loadGeneratedDir(currentDir);
  const previous = againstDir ? loadGeneratedDir(againstDir) : {};

  let hasReviewRequired = false;
  const slugs = new Set([...Object.keys(current), ...Object.keys(previous)]);
  for (const slug of [...slugs].sort()) {
    const result = diffContent(previous[slug] ?? [], current[slug] ?? []);
    if (
      result.added.length === 0 &&
      result.removed.length === 0 &&
      result.changed.length === 0
    ) {
      continue;
    }
    console.log(`${slug}:`);
    if (result.added.length > 0)
      console.log(`  added: ${result.added.join(", ")}`);
    if (result.removed.length > 0)
      console.log(`  removed: ${result.removed.join(", ")}`);
    if (result.changed.length > 0) {
      hasReviewRequired = true;
      console.log(`  REVIEW REQUIRED:`);
      for (const entry of result.changed) {
        console.log(`    ${entry.id}: ${entry.reason}`);
      }
    }
  }

  if (!hasReviewRequired) {
    console.log(
      againstDir === currentDir
        ? "diff: comparing generated/ against itself — no changes by construction."
        : "diff: no review-required changes.",
    );
  } else {
    process.exitCode = 1;
  }
}

main();
