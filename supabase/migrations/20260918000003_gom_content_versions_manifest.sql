-- Finding 5 (Phase 6 review): gom_content_versions previously stored only
-- a version string + a checksum — enough to prove "nothing changed", but
-- not enough to REBUILD the ContentRegistry a match with that
-- content_version was actually played against. A replay that resolves
-- its registry from whatever content this repo currently has deployed
-- (not from the database) is not really "replay from the database
-- alone" — it silently depends on the deploying repo never having moved
-- on.
--
-- This column carries the full published snapshot: `{manifest,
-- definitions}` (see @gom/content's StoredContentSnapshot /
-- contentFromStoredSnapshot) — the manifest metadata PLUS every raw
-- CardDefinition needed to rebuild the exact registry, written by
-- packages/content/pipeline/registerVersion.ts's content:register-version
-- script. Nullable: existing rows registered before this migration (and
-- any future row registered from a manifest snapshot that genuinely
-- isn't available) have no way to backfill this column short of
-- re-running content:register-version for that version — never invented
-- or fabricated here.
alter table gom_content_versions
  add column if not exists manifest jsonb;

comment on column gom_content_versions.manifest is
  'Full published content snapshot for this version: '
  '{manifest: ContentManifest, definitions: CardDefinition[]} — enough to '
  'rebuild the exact ContentRegistry a match with this content_version '
  'was played against, via @gom/content''s contentFromStoredSnapshot, '
  'without depending on whatever content this repo currently has '
  'deployed. Written by packages/content/pipeline/registerVersion.ts''s '
  'content:register-version script. Nullable: rows registered before '
  'this column existed have none.';
