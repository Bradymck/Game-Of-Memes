"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { usePrivy } from "@privy-io/react-auth";

interface GameOverScreenProps {
  playerWon: boolean;
  playerHealth: number;
  opponentHealth: number;
  cardsPlayed: number;
  damageDealt: number;
  turnCount: number;
  difficulty: string;
  matchStartTime: number;
  onPlayAgain: () => void;
}

export function GameOverScreen({
  playerWon,
  playerHealth,
  opponentHealth,
  cardsPlayed,
  damageDealt,
  turnCount,
  difficulty,
  matchStartTime,
  onPlayAgain,
}: GameOverScreenProps) {
  const { user } = usePrivy();
  const hasRecordedRef = useRef(false); // Prevent double-recording (React Strict Mode protection)

  // Record match result to Supabase when screen appears (only once!)
  // No on-chain settlement in v1 (SoulTokenV2 removed, see docs/adr/006-no-token-economics-v1.md).
  useEffect(() => {
    async function recordMatchResult() {
      if (hasRecordedRef.current) return;
      hasRecordedRef.current = true;

      if (!user?.wallet?.address) return;

      try {
        const durationSeconds = Math.floor(
          (Date.now() - matchStartTime) / 1000,
        );

        await fetch("/api/matches", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            playerAddress: user.wallet.address,
            playerWon,
            playerHealth,
            opponentHealth,
            cardsPlayed,
            damageDealt,
            turnCount,
            difficulty,
            durationSeconds,
          }),
        });
      } catch (error) {
        // Gracefully fail - match history recording is optional
        console.warn(
          "Failed to record match to Supabase (non-critical):",
          error,
        );
      }
    }

    recordMatchResult();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only run once when component mounts

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50">
      <div className="relative max-w-lg w-full mx-4">
        {/* Victory/Defeat Banner */}
        <div
          className={cn(
            "relative rounded-t-2xl p-8 text-center border-4",
            playerWon
              ? "bg-gradient-to-b from-amber-500 to-amber-700 border-amber-400"
              : "bg-gradient-to-b from-red-900 to-red-950 border-red-700",
          )}
        >
          <h1 className="text-6xl font-bold text-white drop-shadow-lg mb-2">
            {playerWon ? "VICTORY!" : "DEFEAT"}
          </h1>
          <p className="text-xl text-white/90">
            {playerWon
              ? "You crushed your opponent!"
              : "Better luck next time..."}
          </p>
        </div>

        {/* Stats Card */}
        <div className="bg-gradient-to-b from-slate-900 to-slate-950 border-4 border-slate-700 rounded-b-2xl p-6">
          <div className="space-y-4">
            {/* Final Health */}
            <div className="flex justify-between items-center text-white">
              <span className="text-lg">Your Health:</span>
              <span className="text-2xl font-bold text-green-400">
                {playerHealth}
              </span>
            </div>
            <div className="flex justify-between items-center text-white">
              <span className="text-lg">Opponent Health:</span>
              <span className="text-2xl font-bold text-red-400">
                {opponentHealth}
              </span>
            </div>

            <div className="border-t border-slate-700 my-4" />

            {/* Match Stats */}
            <div className="flex justify-between items-center text-white/80">
              <span>Cards Played:</span>
              <span className="font-bold">{cardsPlayed}</span>
            </div>
            <div className="flex justify-between items-center text-white/80">
              <span>Total Damage Dealt:</span>
              <span className="font-bold">{damageDealt}</span>
            </div>

            {/* Play Again Button */}
            <button
              onClick={onPlayAgain}
              className={cn(
                "w-full py-4 rounded-lg font-bold text-xl transition-all duration-200",
                "shadow-lg hover:shadow-xl hover:scale-105",
                playerWon
                  ? "bg-gradient-to-b from-amber-500 to-amber-700 hover:from-amber-400 hover:to-amber-600 text-white"
                  : "bg-gradient-to-b from-blue-500 to-blue-700 hover:from-blue-400 hover:to-blue-600 text-white",
              )}
            >
              Play Again
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
