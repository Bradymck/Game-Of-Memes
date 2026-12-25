-- Finding 4 (Phase 6 review): the leaderboard was sybil-farmable — every
-- match counted regardless of who played it, so a self-minted identity
-- pair (two guest ids under the same actor's control) could inflate a
-- win count with zero real opposition. This migration is the DATA-SIDE
-- half of the fix (the Lobby-side half — rejecting the same identity in
-- both seats of one match, SELF_MATCH — lives in apps/match/src/durable/
-- Lobby.ts).
--
-- gom_leaderboard now requires a player to have completed (gom_matches.
-- complete = true, per the previous migration) at least 5 matches
-- against at least 3 DISTINCT opponents before appearing at all — a
-- pure self-match farm (even one working around the Lobby guard some
-- other way, e.g. two real guest identities the same person controls)
-- needs real variety of opposition to ever show up, not just volume.
-- Ranked by wins, losses as the tiebreak (not the old wins-minus-losses
-- differential) — apps/web's /leaderboard page already labels this
-- "Wins and losses (unranked)" to be honest that this is not a skill
-- rating.
create or replace view gom_leaderboard as
with completed_matches as (
  select
    match_id,
    player_ids ->> 0 as seat0,
    player_ids ->> 1 as seat1
  from gom_matches
  where complete = true
),
per_player_matches as (
  select seat0 as player_id, seat1 as opponent_id from completed_matches
  union all
  select seat1 as player_id, seat0 as opponent_id from completed_matches
),
eligibility as (
  select
    player_id,
    count(*) as matches_played,
    count(distinct opponent_id) as distinct_opponents
  from per_player_matches
  group by player_id
)
select
  s.player_id,
  s.wins,
  s.losses,
  s.draws,
  rank() over (
    order by s.wins desc, s.losses asc, s.player_id asc
  ) as rank
from gom_player_stats s
join eligibility e on e.player_id = s.player_id
where e.matches_played >= 5 and e.distinct_opponents >= 3;

comment on view gom_leaderboard is
  'Public read-only leaderboard: wins/losses/draws/rank per player_id, '
  'ranked by wins with losses as the tiebreak. Finding 4: a player must '
  'have at least 5 COMPLETE matches (gom_matches.complete = true) '
  'against at least 3 distinct opponents to appear at all — raises the '
  'cost of pure self-match farming (paired with the Lobby-level '
  'SELF_MATCH guard). No wallet lookups, no match detail, no token/'
  'economy fields — this is the only thing anon can ever read from this '
  'project''s Game of Memes tables. apps/web''s /api/leaderboard route '
  'reads this with the anon key.';

grant select on gom_leaderboard to anon, authenticated;
