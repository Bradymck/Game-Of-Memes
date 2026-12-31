"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type {
  LeaderboardEntry,
  LeaderboardResponse,
} from "@/app/api/leaderboard/handler";

/** Shortens a player id for display the same way a wallet address is
 * usually shown elsewhere in this app (`0x1234…abcd`) — this is NOT a
 * wallet lookup: `player_id` is shown exactly as stored, just truncated.
 * A short non-address id (e.g. a dev/guest id) is returned unchanged. */
function shortenPlayerId(playerId: string): string {
  if (playerId.length <= 14) return playerId;
  return `${playerId.slice(0, 6)}…${playerId.slice(-4)}`;
}

const PAGE_SIZE = 50;

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; entries: LeaderboardEntry[]; hasMore: boolean };

/**
 * Phase 6 (Milestone D): the public, read-only leaderboard. Reads
 * `/api/leaderboard`, which in turn reads the `gom_leaderboard` view with
 * the anon key — wins/losses/draws/rank only, no wallet lookups, no match
 * detail, no on-chain/token data of any kind (results are off-chain per
 * the plan's "no token economics in v1" decision).
 *
 * Finding 4: labeled "Wins and losses (unranked)" — `rank` here is a
 * plain wins-desc/losses-asc ordering over players who've cleared the
 * eligibility bar (>=5 complete matches, >=3 distinct opponents), not a
 * skill rating (no MMR/ELO/seasons). Finding 15: paginated with simple
 * Prev/Next controls instead of one unbounded fetch, and a generic error
 * message (the API never sends back raw query/database detail).
 */
export default function LeaderboardPage() {
  const router = useRouter();
  const [offset, setOffset] = useState(0);
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });

    async function load() {
      try {
        const res = await fetch(
          `/api/leaderboard?limit=${PAGE_SIZE}&offset=${offset}`,
        );
        if (!res.ok) {
          throw new Error("request failed");
        }
        const body = (await res.json()) as LeaderboardResponse;
        if (!cancelled) {
          setState({
            status: "ready",
            entries: body.entries,
            hasMore: body.hasMore,
          });
        }
      } catch {
        if (!cancelled) {
          setState({
            status: "error",
            message: "Something went wrong loading the leaderboard.",
          });
        }
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [offset]);

  return (
    <main className="min-h-screen w-full bg-gradient-to-b from-slate-950 via-emerald-950/40 to-slate-950 flex flex-col items-center gap-8 p-8">
      <div className="w-full max-w-2xl flex items-center justify-between">
        <button
          onClick={() => router.push("/")}
          className="text-amber-200/60 text-sm underline hover:text-amber-200"
        >
          &larr; Back
        </button>
        <h1 className="text-3xl font-bold text-amber-200 drop-shadow-lg">
          Wins and losses (unranked)
        </h1>
        <div className="w-12" />
      </div>

      <div
        className="w-full max-w-2xl rounded-xl border-2 border-amber-900/40 bg-black/30 overflow-hidden"
        data-testid="leaderboard-table"
      >
        {state.status === "loading" && (
          <p className="text-amber-100/60 text-center p-8">Loading…</p>
        )}

        {state.status === "error" && (
          <p
            className="text-red-400 text-center p-8"
            data-testid="leaderboard-error"
          >
            {state.message}
          </p>
        )}

        {state.status === "ready" && state.entries.length === 0 && (
          <p className="text-amber-100/60 text-center p-8">
            No completed matches yet — be the first.
          </p>
        )}

        {state.status === "ready" && state.entries.length > 0 && (
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-amber-900/40 text-amber-200/70 text-sm uppercase tracking-wider">
                <th className="p-3">Rank</th>
                <th className="p-3">Player</th>
                <th className="p-3 text-right">Wins</th>
                <th className="p-3 text-right">Losses</th>
                <th className="p-3 text-right">Draws</th>
              </tr>
            </thead>
            <tbody>
              {state.entries.map((entry) => (
                <tr
                  key={entry.playerId}
                  className="border-b border-amber-900/20 text-amber-50"
                  data-testid="leaderboard-row"
                >
                  <td className="p-3 text-amber-200/80">#{entry.rank}</td>
                  <td className="p-3 font-mono text-sm">
                    {shortenPlayerId(entry.playerId)}
                  </td>
                  <td className="p-3 text-right">{entry.wins}</td>
                  <td className="p-3 text-right">{entry.losses}</td>
                  <td className="p-3 text-right">{entry.draws}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {state.status === "ready" && (offset > 0 || state.hasMore) && (
        <div className="w-full max-w-2xl flex items-center justify-between">
          <button
            data-testid="leaderboard-prev"
            disabled={offset === 0}
            onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
            className="text-amber-200/80 text-sm underline disabled:opacity-30 disabled:no-underline hover:text-amber-200"
          >
            &larr; Prev
          </button>
          <button
            data-testid="leaderboard-next"
            disabled={!state.hasMore}
            onClick={() => setOffset((o) => o + PAGE_SIZE)}
            className="text-amber-200/80 text-sm underline disabled:opacity-30 disabled:no-underline hover:text-amber-200"
          >
            Next &rarr;
          </button>
        </div>
      )}
    </main>
  );
}
