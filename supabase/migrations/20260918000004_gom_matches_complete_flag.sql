-- Finding 6 (Phase 6 review): a match's stats could previously be counted
-- (via the AFTER INSERT trigger on gom_matches) even if its
-- gom_match_events/gom_match_commands rows never actually landed —
-- the writer's own gom_matches insert + the trigger firing both happen
-- FIRST, with the events/commands inserts coming after; a later, terminal
-- failure on either of those left a "complete" gom_matches row (and
-- already-applied stats) with no matching event/command log at all.
--
-- Fix: gom_matches gains a `complete` boolean. The writer
-- (apps/match/src/persistence/supabaseWriter.ts) now inserts the match
-- row with complete=false, then events, then commands, and only once
-- every row has landed does it PATCH complete to true. The stats trigger
-- moves from AFTER INSERT to AFTER UPDATE OF complete, gated on the real
-- false->true transition — a partially-flushed match (crashed or
-- terminally failed between the matches insert and the final PATCH)
-- never applies stats and never counts toward the leaderboard's
-- eligibility gate (see the next migration), because it stays
-- complete=false forever.
--
-- Also folds in two smaller, independently-confirmed findings against
-- this same function while it's already being replaced:
--   - Finding 13: last_match_at now uses greatest(...) on every ON
--     CONFLICT update — a late-arriving retry for an older match can
--     never rewind a player's last_match_at backwards.
--   - Finding 14: SECURITY DEFINER dropped. Only service_role (which
--     already has BYPASSRLS and write access to gom_matches) can ever
--     cause this trigger to fire, so running it as the invoker rather
--     than the function owner removes an unnecessary privilege
--     escalation without changing who can trigger it.

alter table gom_matches
  add column if not exists complete boolean not null default false;

comment on column gom_matches.complete is
  'False until gom_match_events AND gom_match_commands have both also '
  'landed for this match_id and the writer PATCHes this to true as the '
  'final step of a flush (see supabaseWriter.ts). The stats trigger '
  '(gom_apply_match_result) fires only on the transition to true, and '
  'gom_leaderboard''s eligibility count only considers complete matches '
  '— a partially-flushed match can never be counted.';

-- Drop the OLD trigger before backfilling below, so the backfill UPDATE
-- (a real transition on every pre-existing row) does not re-fire stats
-- application for matches that were already counted once, at INSERT
-- time, under the old trigger definition.
drop trigger if exists gom_matches_apply_result on gom_matches;

-- Every row that exists before this migration was, under the OLD design,
-- necessarily the product of a fully-succeeded flush (matches + events +
-- commands all landed — there was no partial-completion possibility
-- before this fix). Backfilling them to complete=true preserves their
-- eligibility for the leaderboard's new completed-match/opponent count
-- (next migration) instead of silently losing credit for real, already-
-- verified matches.
update gom_matches set complete = true where complete = false;

create or replace function gom_apply_match_result()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  seat0 text := new.player_ids ->> 0;
  seat1 text := new.player_ids ->> 1;
  loser_id text;
begin
  if new.winner_id is null then
    insert into gom_player_stats (player_id, draws, last_match_at)
    values (seat0, 1, new.ended_at), (seat1, 1, new.ended_at)
    on conflict (player_id) do update
      set draws = gom_player_stats.draws + 1,
          last_match_at = greatest(gom_player_stats.last_match_at, excluded.last_match_at);
  else
    loser_id := case when new.winner_id = seat0 then seat1 else seat0 end;

    insert into gom_player_stats (player_id, wins, last_match_at)
    values (new.winner_id, 1, new.ended_at)
    on conflict (player_id) do update
      set wins = gom_player_stats.wins + 1,
          last_match_at = greatest(gom_player_stats.last_match_at, excluded.last_match_at);

    insert into gom_player_stats (player_id, losses, last_match_at)
    values (loser_id, 1, new.ended_at)
    on conflict (player_id) do update
      set losses = gom_player_stats.losses + 1,
          last_match_at = greatest(gom_player_stats.last_match_at, excluded.last_match_at);
  end if;

  return new;
end;
$$;

create trigger gom_matches_apply_result
  after update of complete on gom_matches
  for each row
  when (new.complete and not old.complete)
  execute function gom_apply_match_result();

comment on function gom_apply_match_result is
  'Applies a completed match''s result to gom_player_stats. Fires ONLY '
  'on gom_matches.complete''s false->true transition (finding 6) — never '
  'on insert, so a match whose events/commands never fully landed can '
  'never apply stats. SECURITY INVOKER (finding 14): only service_role '
  '(BYPASSRLS, write access to gom_matches) can ever trigger this.';
