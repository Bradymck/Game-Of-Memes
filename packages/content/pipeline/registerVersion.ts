/**
 * `content:register-version` — Phase 6 (persistence + leaderboard): reads
 * the currently PUBLISHED `generated/manifest.json` (i.e. one that already
 * has `content:publish`'s `publishedAt` stamp) and upserts its
 * `contentVersion` + a derived checksum into the dedicated Game of Memes
 * Supabase project's `gom_content_versions` table, over PostgREST, using
 * the SERVICE ROLE key (RLS denies anon/authenticated on this table
 * entirely — see `supabase/migrations/20260918000001_gom_core.sql`).
 *
 * This table has no foreign-key relationship to `gom_matches` — a match's
 * own `content_version` column is recorded verbatim from what the match
 * server actually played with, independent of whether that version has
 * been "registered" here yet. `gom_content_versions` is an audit/registry
 * table (what versions exist, when, with what checksum/changelog), not a
 * gate on gameplay.
 *
 * Usage (never pass secrets as literal values in shell history/files —
 * export them from your secret store into a shell variable first; see
 * .claude/rules/credentials.md for this project's own conventions):
 *
 *   SUPABASE_URL=$(your-secret-store-get SUPABASE_URL) \
 *   SUPABASE_SERVICE_ROLE_KEY=$(your-secret-store-get SUPABASE_SERVICE_ROLE_KEY) \
 *   pnpm --filter @gom/content content:register-version -- \
 *     --changelog "0.4.0: 7-collection full ingest"
 *
 * `--changelog` is optional. Upsert (`Prefer: resolution=merge-
 * duplicates`, not ignore-duplicates) — re-running this for a version
 * already registered updates its checksum/changelog rather than silently
 * no-op'ing, since a human might legitimately re-run it after editing the
 * changelog text.
 *
 * FINDING 5 (Phase 6 review): the row this script writes now also carries
 * a `manifest` jsonb column — `{manifest, definitions}`, i.e. the full
 * published `ContentManifest` PLUS every raw `CardDefinition` (both from
 * `loadPublishedContent()`, the SAME loader `apps/web`/`apps/match` build
 * their live `ContentRegistry` from) — not just a version string and a
 * checksum. A version + checksum alone proves nothing changed but can't
 * REBUILD the registry a match was played against; this column is what
 * makes a match's replay genuinely reproducible from the database alone,
 * independent of whatever content this repo happens to have deployed
 * later. See `@gom/content`'s `contentFromStoredSnapshot`, the read side
 * of this same shape.
 */
import { fnv1a32, toHex32 } from "../src/classifier/hash";
import { loadPublishedContent } from "../src/publishedContent";
import type { StoredContentSnapshot } from "../src/publishedContent";

function parseChangelogArg(): string | null {
  const args = process.argv.slice(2);
  const i = args.indexOf("--changelog");
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1]! : null;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `content:register-version: ${name} is required. Export it from your ` +
        `secret store into a shell variable — never write it to any file. ` +
        `See this script's own doc comment for the exact command.`,
    );
  }
  return value;
}

/** No single manifest-wide checksum field exists (only per-collection
 * ones — see `manifest.ts`'s `CollectionManifestEntrySchema`), so this
 * combines every collection's own checksum, sorted by slug for
 * determinism, through the same FNV-1a hash the classifier itself uses
 * everywhere else in this package. Changes iff any collection's
 * generated output changes. */
export function computeManifestChecksum(manifest: {
  collections: Record<string, { checksum: string }>;
}): string {
  const parts = Object.entries(manifest.collections)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([slug, entry]) => `${slug}:${entry.checksum}`)
    .join("|");
  return toHex32(fnv1a32(parts));
}

async function main(): Promise<void> {
  // The SAME loader `apps/web`/`apps/match` build their live
  // `ContentRegistry` from — see this file's own header comment on why
  // (finding 5) this is what makes the row this script writes usable as
  // the ACTUAL replay input, not just an audit trail.
  const content = loadPublishedContent();
  const manifest = content.manifest;
  // `publishedAt` is only set once `content:publish` has stamped this
  // manifest (see that script's own doc comment). Registering a
  // not-yet-`content:publish`-ed manifest is still allowed — this
  // registry is a record of "a contentVersion existed with this
  // checksum at this time", not a gate that forces publish-before-
  // register — so an absent `publishedAt` falls back to "now" rather
  // than erroring, with that fallback logged so it's never silently
  // confused for a real publish timestamp.
  let publishedAt = manifest.publishedAt;
  if (!publishedAt) {
    publishedAt = new Date().toISOString();
    console.warn(
      `content:register-version: manifest has no publishedAt (content:publish ` +
        `was never run for ${manifest.contentVersion}) — recording ${publishedAt} ` +
        "(now) as this row's published_at instead.",
    );
  }

  const supabaseUrl = requireEnv("SUPABASE_URL");
  const serviceRoleKey = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
  const checksum = computeManifestChecksum(manifest);
  const changelog = parseChangelogArg();

  // Finding 5: the full snapshot this version was actually built from —
  // enough for `contentFromStoredSnapshot` to rebuild the exact
  // `ContentRegistry` a match with this `content_version` was played
  // against, read back by `content_version` alone, independent of
  // whatever `generated/*.json` this repo ships later.
  const snapshot: StoredContentSnapshot = {
    manifest,
    definitions: content.definitions,
  };

  const response = await fetch(`${supabaseUrl}/rest/v1/gom_content_versions`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify([
      {
        version: manifest.contentVersion,
        checksum,
        published_at: publishedAt,
        changelog,
        manifest: snapshot,
      },
    ]),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `content:register-version: PostgREST insert failed (${response.status}): ${body}`,
    );
  }

  console.log(
    `content:register-version — registered contentVersion ` +
      `${manifest.contentVersion} (checksum ${checksum}) in ` +
      "gom_content_versions.",
  );
}

// Only run as a side effect when executed directly (`tsx
// pipeline/registerVersion.ts` / `pnpm content:register-version`) — never
// when imported as a module (e.g. `__tests__/registerVersion.test.ts`
// importing `computeManifestChecksum`, a pure function that needs no env
// var and must not trigger a real network call just by being imported).
const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === `file://${process.argv[1]}`;

if (isMainModule) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
