-- Game of Memes — Phase 6 persistence schema.
--
-- Dedicated Supabase project (ref hvxgsrvuviawhhcoqwhz), not the old
-- shared one. Self-contained: nothing here depends on anything under
-- supabase/migrations_legacy/ (those were never applied anywhere).
--
-- Design: the match server (apps/match's `MatchRoom` Durable Object) is
-- the ONLY writer, using the service role key over PostgREST — see
-- apps/match/src/persistence/supabaseWriter.ts. There is no
-- client-writable insert path into any of these tables; `anon` gets
-- read-only access to the `gom_leaderboard` VIEW only (next migration),
-- never these base tables. No token/on-chain columns anywhere — match
-- results are off-chain, wins/losses only.

-- ---------------------------------------------------------------------
-- gom_matches — one row per completed match (only completed matches are
-- persisted in v1; see MatchRoom's MatchEnded-triggered flush).
-- ---------------------------------------------------------------------
create table if not exists gom_matches (
  match_id text primary key,
  content_version text not null,
  seed text not null,
  -- Exactly two player ids, in seat order [player0, player1]. jsonb array
  -- rather than two columns so `gom_apply_match_result()` below can index
  -- into it positionally without caring which seat is "player one".
  player_ids jsonb not null,
  -- playerId -> ordered array of CardInstance ids (the deck snapshot
  -- frozen at match seed time — apps/match's `MatchMeta.deckSnapshot`).
  deck_snapshot jsonb not null,
  winner_id text,
  end_reason text not null check (
    end_reason in ('hero_death', 'concede', 'timeout', 'aborted')
  ),
  turn_count integer not null,
  command_count integer not null,
  -- @gom/engine's hashState(finalState) — canonical FNV-1a hash. The
  -- replay guarantee (see apps/match's replay integrity test) is:
  -- replay(createMatchInput, gom_match_commands ordered by cmd_seq).hash
  -- === this column, for every persisted match.
  final_state_hash text not null,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint gom_matches_player_ids_shape check (
    jsonb_typeof(player_ids) = 'array' and jsonb_array_length(player_ids) = 2
  ),
  constraint gom_matches_winner_is_a_player check (
    winner_id is null
    or winner_id = (player_ids ->> 0)
    or winner_id = (player_ids ->> 1)
  )
);

comment on table gom_matches is
  'One row per completed Game of Memes match. Written once by the match '
  'server''s service-role key, upserted idempotently by match_id '
  '(ON CONFLICT DO NOTHING) so a retried flush never double-writes or '
  'double-counts stats (see gom_apply_match_result below).';

-- ---------------------------------------------------------------------
-- gom_match_events — the engine's own event log, verbatim (not the
-- per-viewer-projected wire form apps/match sends to clients — the raw
-- MatchEvent JSON the DO's local `events` SQLite table already stores).
-- ---------------------------------------------------------------------
create table if not exists gom_match_events (
  match_id text not null references gom_matches (match_id) on delete cascade,
  server_seq integer not null,
  -- 'public' or a specific player id — mirrors the DO's own
  -- `playerVisibility` column (hidden-info events like a player's own
  -- CardDrawn are tagged with that player's id, everything else 'public').
  -- Informational only: nothing reads this to enforce access server-side
  -- here, since anon never gets any access to this table at all.
  player_visibility text not null,
  event jsonb not null,
  primary key (match_id, server_seq)
);

comment on table gom_match_events is
  'Verbatim MatchEvent log per match, bulk-inserted from the match '
  'server''s local SQLite events table. Not used for replay (the engine''s '
  'replay() folds Commands, not Events) — kept as the human/debug-facing '
  'record of what happened. See gom_match_commands for the replay input.';

-- ---------------------------------------------------------------------
-- gom_match_commands — the actual replay input. @gom/engine's replay()
-- is `commands.reduce(applyCommand, createMatch(createMatchInput, ctx))`
-- — it takes Commands, not Events, so Events alone cannot reproduce a
-- match. This table is what makes replay genuinely reproducible: every
-- command applied to the match (client-issued or server-synthesized —
-- Timeout/Abort/the mulligan-timeout auto-keep — every applyCommand call
-- site in MatchRoom.ts) is logged in application order.
-- ---------------------------------------------------------------------
create table if not exists gom_match_commands (
  match_id text not null references gom_matches (match_id) on delete cascade,
  cmd_seq integer not null,
  -- null only for `Abort` (a matchId-scoped command with no acting seat).
  player_id text,
  command jsonb not null,
  primary key (match_id, cmd_seq)
);

comment on table gom_match_commands is
  'Ordered Command log per match — the actual replay() input. '
  'createMatch(matchId, seed, contentVersion, playerId+deck per seat) '
  'from gom_matches, then fold these commands in cmd_seq order, must '
  'reproduce gom_matches.final_state_hash exactly.';

-- ---------------------------------------------------------------------
-- gom_player_stats — maintained by a trigger on gom_matches insert (not
-- by the writer directly), so it is automatically as idempotent as the
-- match-row upsert: ON CONFLICT DO NOTHING on gom_matches means a
-- retried flush's INSERT never re-fires this AFTER INSERT trigger.
-- ---------------------------------------------------------------------
create table if not exists gom_player_stats (
  player_id text primary key,
  wins integer not null default 0,
  losses integer not null default 0,
  draws integer not null default 0,
  last_match_at timestamptz
);

comment on table gom_player_stats is
  'Per-player win/loss/draw counters, maintained ONLY by '
  'gom_apply_match_result() (an AFTER INSERT trigger on gom_matches). '
  'Never written directly by the match server — this is what makes an '
  'accidental double-flush safe: the trigger only runs on a row that '
  'actually got inserted.';

create or replace function gom_apply_match_result()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  seat0 text := new.player_ids ->> 0;
  seat1 text := new.player_ids ->> 1;
  loser_id text;
begin
  if new.winner_id is null then
    -- No-fault draw/abort (engine's `Abort` command, reason 'aborted'):
    -- both seats get a draw, nobody gets a win or a loss.
    insert into gom_player_stats (player_id, draws, last_match_at)
    values (seat0, 1, new.ended_at), (seat1, 1, new.ended_at)
    on conflict (player_id) do update
      set draws = gom_player_stats.draws + 1,
          last_match_at = excluded.last_match_at;
  else
    loser_id := case when new.winner_id = seat0 then seat1 else seat0 end;

    insert into gom_player_stats (player_id, wins, last_match_at)
    values (new.winner_id, 1, new.ended_at)
    on conflict (player_id) do update
      set wins = gom_player_stats.wins + 1,
          last_match_at = excluded.last_match_at;

    insert into gom_player_stats (player_id, losses, last_match_at)
    values (loser_id, 1, new.ended_at)
    on conflict (player_id) do update
      set losses = gom_player_stats.losses + 1,
          last_match_at = excluded.last_match_at;
  end if;

  return new;
end;
$$;

drop trigger if exists gom_matches_apply_result on gom_matches;
create trigger gom_matches_apply_result
  after insert on gom_matches
  for each row
  execute function gom_apply_match_result();

-- ---------------------------------------------------------------------
-- gom_content_versions — one row per published packages/content
-- manifest version, written by `pnpm --filter @gom/content
-- content:register-version` (service role).
-- ---------------------------------------------------------------------
create table if not exists gom_content_versions (
  version text primary key,
  checksum text not null,
  published_at timestamptz not null default now(),
  changelog text
);

comment on table gom_content_versions is
  'Published packages/content manifest versions. Written by '
  'packages/content''s content:register-version script (service role), '
  'never by the match server or apps/web.';

-- ---------------------------------------------------------------------
-- gom_balance_flags — the balance loop's output sink (per the plan's
-- "Balance loop" section: headless sim / loss-vote signal -> this table
-- -> human review -> registry edit -> re-sim). Not written by anything
-- in Phase 6 itself; the table exists now so Phase 6's schema is the
-- complete Milestone-D set the plan calls for.
-- ---------------------------------------------------------------------
create table if not exists gom_balance_flags (
  id uuid primary key default gen_random_uuid(),
  definition_id text not null,
  reason text not null,
  metrics jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

comment on table gom_balance_flags is
  'Balance-signal sink (per-definition win-rate contributions, loss-vote '
  'weighted signals). Human-reviewed input to the content registry, '
  'never authoritative on its own. Not populated by Phase 6.';

create index if not exists gom_balance_flags_definition_id_idx
  on gom_balance_flags (definition_id);

-- ---------------------------------------------------------------------
-- RLS: enabled on every table above, with ZERO policies. Postgres denies
-- all access to a non-owner role once RLS is enabled and no policy
-- grants it — this is true regardless of any schema-level GRANT (Supabase
-- projects grant broad default privileges on `public` to `anon`/
-- `authenticated`, which is exactly why RLS, not GRANT, is the real
-- boundary). The `service_role` Postgres role has BYPASSRLS and is
-- unaffected — that's how the match server's service-role key writes.
-- `anon`/`authenticated` get read access to exactly one thing:
-- `gom_leaderboard`, a VIEW defined in the next migration (a view's
-- default, non-security-invoker execution runs with the view owner's
-- privileges, which bypasses these tables' RLS for that one read path
-- only — the standard Supabase pattern for a public-safe aggregate over
-- an otherwise-locked-down table).
-- ---------------------------------------------------------------------
alter table gom_matches enable row level security;
alter table gom_match_events enable row level security;
alter table gom_match_commands enable row level security;
alter table gom_player_stats enable row level security;
alter table gom_content_versions enable row level security;
alter table gom_balance_flags enable row level security;

-- Defense in depth: explicit revokes, even though RLS alone already
-- blocks anon/authenticated with no policies defined.
revoke all on gom_matches from anon, authenticated;
revoke all on gom_match_events from anon, authenticated;
revoke all on gom_match_commands from anon, authenticated;
revoke all on gom_player_stats from anon, authenticated;
revoke all on gom_content_versions from anon, authenticated;
revoke all on gom_balance_flags from anon, authenticated;
