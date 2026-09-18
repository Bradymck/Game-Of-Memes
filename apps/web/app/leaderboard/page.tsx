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

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; entries: LeaderboardEntry[] };

/**
 * Phase 6 (Milestone D): the public, read-only leaderboard. Reads
 * `/api/leaderboard`, which in turn reads the `gom_leaderboard` view with
 * the anon key — wins/losses/draws/rank only, no wallet lookups, no match
 * detail, no on-chain/token data of any kind (results are off-chain per
 * the plan's "no token economics in v1" decision).
 */
export default function LeaderboardPage() {
  const router = useRouter();
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const res = await fetch("/api/leaderboard?limit=100");
        if (!res.ok) {
          throw new Error(`Leaderboard request failed (${res.status})`);
        }
        const body = (await res.json()) as LeaderboardResponse;
        if (!cancelled) {
          setState({ status: "ready", entries: body.entries });
        }
      } catch (err) {
        if (!cancelled) {
          setState({
            status: "error",
            message: err instanceof Error ? err.message : "Unknown error",
          });
        }
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, []);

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
          Leaderboard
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
            Couldn&apos;t load the leaderboard: {state.message}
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
    </main>
  );
}
