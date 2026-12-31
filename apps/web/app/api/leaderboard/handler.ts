import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * GET /api/leaderboard's response shape. Deliberately just wins/losses/
 * draws/rank per player id — no wallet lookups, no match detail, no
 * token/economy fields (per the plan's "no token economics in v1"
 * decision, match results are off-chain and this is the only public
 * read). `playerId` is shown shortened by the client, never resolved
 * against a wallet here.
 */
export interface LeaderboardEntry {
  playerId: string;
  wins: number;
  losses: number;
  draws: number;
  rank: number;
}

export interface LeaderboardResponse {
  entries: LeaderboardEntry[];
  limit: number;
  offset: number;
  /** Finding 15: `true` iff this page was full (`entries.length ===
   * limit`), i.e. there's plausibly another page after this one — a
   * cheap heuristic that avoids a separate COUNT(*) query against the
   * view just to drive "Next" button enablement. */
  hasMore: boolean;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
/** Finding 15: `clampOffset` previously had no upper bound at all — an
 * absurd `?offset=` could still reach PostgREST (and Postgres) as a
 * real, if pointless, query. 10,000 is far beyond any offset a real
 * "Next" click could ever reach through the UI's own paging. */
const MAX_OFFSET = 10_000;

/** 30s edge/browser cache — a leaderboard changing mid-match doesn't need
 * to be observed within seconds, and this is the one place `anon` traffic
 * could plausibly spike (a lobby's pre-match screen links here). */
const CACHE_CONTROL = "public, max-age=30, s-maxage=30";

function clampLimit(raw: string | null): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.floor(parsed));
}

function clampOffset(raw: string | null): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(MAX_OFFSET, Math.floor(parsed));
}

interface LeaderboardRow {
  player_id: string;
  wins: number;
  losses: number;
  draws: number;
  rank: number;
}

/**
 * Reads the `gom_leaderboard` VIEW (never `gom_matches`/`gom_player_stats`
 * directly — see the Phase 6 migration's RLS comment: those are locked
 * down, this view is the one thing `anon` can select) via `deps.supabase`
 * — normally `getSupabase()`'s cached anon client (`route.ts`), or a
 * client built with an injected `fetch` in tests (`@supabase/supabase-js`
 * accepts `{ global: { fetch } }`), which is how this handler is unit
 * tested with a fake `fetch` instead of a real Postgres connection.
 */
export async function handleLeaderboardRequest(
  request: NextRequest,
  deps: { supabase: SupabaseClient },
): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const limit = clampLimit(searchParams.get("limit"));
  const offset = clampOffset(searchParams.get("offset"));

  const { data, error } = await deps.supabase
    .from("gom_leaderboard")
    .select("player_id, wins, losses, draws, rank")
    .order("rank", { ascending: true })
    .range(offset, offset + limit - 1);

  if (error) {
    // Finding 15: the client response never echoes `error.message` (a
    // PostgREST/Postgres error can embed schema/query internals) — a
    // generic message + a stable code only. The real detail is still
    // available server-side, in this log line, for operators.
    console.error(
      "[gom-web] /api/leaderboard query failed:",
      error.code,
      error.message,
    );
    return NextResponse.json(
      { error: "Failed to load leaderboard", code: "LEADERBOARD_QUERY_FAILED" },
      { status: 502 },
    );
  }

  const rows = (data ?? []) as LeaderboardRow[];
  const entries: LeaderboardEntry[] = rows.map((row) => ({
    playerId: row.player_id,
    wins: row.wins,
    losses: row.losses,
    draws: row.draws,
    rank: row.rank,
  }));

  const body: LeaderboardResponse = {
    entries,
    limit,
    offset,
    hasMore: entries.length === limit,
  };
  return NextResponse.json(body, {
    headers: { "Cache-Control": CACHE_CONTROL },
  });
}
