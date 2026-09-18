# Legacy migrations (never applied)

These three files were written before Game of Memes had its own dedicated
Supabase project. They targeted a different, shared Supabase project (the
one `gom-supabase-service-role-key` in Keychain points at) and were never
run against it — `20260212_match_history.sql`'s own header says so
explicitly ("the agent cannot apply it ... a human must run this
manually"), and there is no record of any of the three ever being pushed.

Phase 6 (see `STATE.md`) created a genuinely dedicated Supabase project for
this game (ref `hvxgsrvuviawhhcoqwhz`) and a new, self-contained migration
set under `supabase/migrations/` (`20260918*_gom_*.sql`) that does not
depend on anything here — no table, type, or function these three files
define is referenced by the new schema.

They are kept (moved here, not deleted) purely as a historical record of
what was drafted for the old shared project:

- `20260212_match_history.sql` — the original, never-applied
  `game_of_memes_matches` table (superseded by `gom_matches` in the new
  schema; the new one has a real `match_id` primary key, RLS, and no
  client-writable insert path).
- `20260306_voice_game_tables.sql` — the voice RPG tables. That feature has
  moved to `AQUAPRIME_RPG` (see Phase 0 notes in `STATE.md`); irrelevant to
  this repo's Supabase project either way.
- `20260916_drop_voice_game_tables.sql` — the forward migration that would
  have dropped the voice tables above, also never applied for the same
  reason.

`supabase db push` only ever looks at `supabase/migrations/` (not this
`_legacy` directory), so none of these three can accidentally apply to the
new project.
