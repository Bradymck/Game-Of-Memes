-- The one thing `anon` (the public, unauthenticated PostgREST role used by
-- NEXT_PUBLIC_SUPABASE_ANON_KEY) may ever read: an aggregate leaderboard,
-- never a raw match row.
--
-- A plain (non security-invoker) view executes with the privileges of its
-- OWNER, not the querying role — so a view owned by the migration-running
-- role (which has BYPASSRLS) can read gom_player_stats even though
-- `anon`/`authenticated` themselves cannot (RLS enabled, zero policies,
-- previous migration). This is the standard Supabase pattern for exposing
-- a safe, aggregated read over an otherwise locked-down table.
create or replace view gom_leaderboard as
select
  player_id,
  wins,
  losses,
  draws,
  rank() over (
    order by wins desc, (wins - losses) desc, player_id asc
  ) as rank
from gom_player_stats;

comment on view gom_leaderboard is
  'Public read-only leaderboard: wins/losses/draws/rank per player_id. '
  'No wallet lookups, no match detail, no token/economy fields — this is '
  'the only thing anon can ever read from this project''s Game of Memes '
  'tables. apps/web''s /api/leaderboard route reads this with the anon '
  'key.';

grant select on gom_leaderboard to anon, authenticated;
