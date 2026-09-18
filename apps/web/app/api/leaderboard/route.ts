import { NextRequest, NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase";
import { handleLeaderboardRequest } from "./handler";

export const dynamic = "force-dynamic";

/**
 * GET /api/leaderboard?limit=&offset=
 *
 * Public, read-only, paginated (default 50, max 100 per page). Reads the
 * dedicated Game of Memes Supabase project's `gom_leaderboard` VIEW with
 * the ANON key — RLS on every base table (`gom_matches`,
 * `gom_match_events`, `gom_match_commands`, `gom_player_stats`) denies
 * anon everything except this one view (see STATE.md's Phase 6 section
 * and `supabase/migrations/20260918000002_gom_leaderboard_view.sql`).
 * There is no write path here or anywhere else client-reachable — the
 * match server (`apps/match`) is the only writer.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return handleLeaderboardRequest(request, { supabase: getSupabase() });
}
