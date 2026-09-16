-- Phase 0: the voice RPG (AquaPrime: The Fading) is removed from this repo's
-- app code and deferred for a port into AQUAPRIME_RPG (see STATE.md and
-- docs/adr/006-no-token-economics-v1.md). Superseding 20260306_voice_game_tables.sql
-- with a forward migration rather than deleting it, so migration history stays
-- reproducible: `supabase db reset` on a fresh environment matches production
-- (which still has 20260306 applied) instead of silently diverging.
DROP TABLE IF EXISTS voice_map_state;
DROP TABLE IF EXISTS voice_game_sessions;
DROP TABLE IF EXISTS voice_players;
