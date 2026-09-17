/**
 * `content:publish` — per the plan's pipeline step: "bumps semver in
 * manifest + CHANGELOG.md; uploading to storage is a documented no-op
 * until Phase 6." The ONE place in this whole pipeline allowed to read
 * the clock (`publishedAt`), per the determinism HARD RULE's own
 * carve-out ("timestamps only in the publish script and passed
 * explicitly") — `build.ts`/`buildContent` never do.
 *
 * Usage: `pnpm --filter @gom/content content:publish -- --bump patch`
 * (`patch`|`minor`|`major`, default `patch`). Stamps
 * `generated/manifest.json`'s `publishedAt`, appends a `CHANGELOG.md`
 * entry, and prints the documented storage-upload no-op.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ContentManifestSchema } from "../src/manifest";

type BumpKind = "patch" | "minor" | "major";

function bumpSemver(version: string, bump: BumpKind): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match)
    throw new Error(
      `publish: manifest contentVersion "${version}" is not plain semver`,
    );
  const [, majorStr, minorStr, patchStr] = match;
  let major = Number(majorStr);
  let minor = Number(minorStr);
  let patch = Number(patchStr);
  if (bump === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (bump === "minor") {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}

function parseBumpArg(): BumpKind {
  const args = process.argv.slice(2);
  const bumpIndex = args.indexOf("--bump");
  const raw = bumpIndex >= 0 ? args[bumpIndex + 1] : "patch";
  if (raw === "patch" || raw === "minor" || raw === "major") return raw;
  throw new Error(
    `publish: unknown --bump value "${raw}" (expected patch|minor|major)`,
  );
}

function main(): void {
  const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const manifestPath = join(packageRoot, "generated", "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(
      `publish: ${manifestPath} does not exist — run content:build first`,
    );
  }

  const manifest = ContentManifestSchema.parse(
    JSON.parse(readFileSync(manifestPath, "utf8")),
  );
  const bump = parseBumpArg();
  const alreadyPublishedVersion = manifest.publishedAt
    ? manifest.contentVersion
    : undefined;
  const nextVersion = alreadyPublishedVersion
    ? bumpSemver(alreadyPublishedVersion, bump)
    : manifest.contentVersion;

  const publishedAt = new Date().toISOString();
  const published = {
    ...manifest,
    contentVersion: nextVersion,
    publishedAt,
  };
  writeFileSync(manifestPath, JSON.stringify(published, null, 2) + "\n");

  const changelogPath = join(packageRoot, "CHANGELOG.md");
  const existingChangelog = existsSync(changelogPath)
    ? readFileSync(changelogPath, "utf8")
    : "# Changelog\n\nAll notable changes to `@gom/content`'s generated content are recorded here.\n";
  const collectionLines = Object.entries(published.collections)
    .map(
      ([slug, entry]) =>
        `  - ${slug}: ${entry.definitionCount} definition(s), checksum ${entry.checksum}`,
    )
    .join("\n");
  const entry = `\n## ${nextVersion} — ${publishedAt}\n\n${collectionLines}\n`;
  writeFileSync(changelogPath, existingChangelog + entry);

  console.log(
    `content:publish — contentVersion ${nextVersion} (publishedAt ${publishedAt})`,
  );
  console.log(
    "content:publish — uploading generated snapshot to Supabase Storage/R2 is a DOCUMENTED NO-OP until Phase 6 (per the plan); this script only stamps the manifest + CHANGELOG.md.",
  );
}

main();
