"use client";

import { cn } from "@/lib/utils";
import type { MatchEndReason, PlayerId } from "@gom/engine";

interface GameOverScreenProps {
  winnerId: PlayerId | null;
  youId: PlayerId;
  reason: MatchEndReason | null;
  turnNumber: number;
  cardsPlayed: number;
  /** Damage dealt to the OPPONENT'S hero specifically — see
   * `animationQueue.ts`'s `MatchStats` doc comment for why minion trades
   * aren't included. */
  damageDealtToOpponentHero: number;
  /**
   * Stage 4b2: the end screen's one call-to-action button, parameterized
   * rather than a hardcoded "Play Again" — solo play's "Play Again with a
   * new seed" stays local-only (per the plan's client contract), while
   * the online screen offers "Back to lobby" instead (there is no
   * restart-in-place for an authoritative match; leaving and creating/
   * joining a fresh room is the only way to play again). Both callers
   * (`app/page.tsx`'s local `Match`, `app/play/online/page.tsx`) build
   * this object rather than this component branching on a mode flag
   * itself.
   */
  primaryAction: { label: string; onClick: () => void };
}

export const REASON_LABEL: Record<MatchEndReason, string> = {
  hero_death: "Hero defeated",
  concede: "Conceded",
  timeout: "Timed out",
  // Server-only `Abort` (see `@gom/engine`'s `AbortCommand`) — no single
  // player is at fault (e.g. `apps/match`'s room-expiry safety net), so
  // this never attributes the ending to either seat like the other three
  // reasons implicitly do.
  aborted: "Match aborted",
};

export function GameOverScreen({
  winnerId,
  youId,
  reason,
  turnNumber,
  cardsPlayed,
  damageDealtToOpponentHero,
  primaryAction,
}: GameOverScreenProps) {
  const playerWon = winnerId === youId;

  // Phase 6: match results are no longer recorded from the client at all.
  // The match server (apps/match's `MatchRoom`) is the only writer —
  // `MatchEnded` inside the authoritative Durable Object is what persists
  // a result (see apps/match/src/persistence/supabaseWriter.ts). This
  // component used to `fetch("/api/matches", { method: "POST", ... })`
  // with a client-supplied outcome and no server verification at all;
  // that route is deleted (see STATE.md's Phase 6 section) rather than
  // left dead, since a client-writable results endpoint is exactly the
  // "client-trusted outcome" pattern the whole match-server rebuild
  // exists to remove.

  return (
    <div
      className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50"
      data-testid="game-over-screen"
    >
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
            {reason
              ? REASON_LABEL[reason]
              : playerWon
                ? "You won."
                : "You lost."}
          </p>
        </div>

        {/* Stats Card */}
        <div className="bg-gradient-to-b from-slate-900 to-slate-950 border-4 border-slate-700 rounded-b-2xl p-6">
          <div className="space-y-4">
            <div className="flex justify-between items-center text-white/80">
              <span>Turns Played:</span>
              <span className="font-bold">{turnNumber}</span>
            </div>
            <div className="flex justify-between items-center text-white/80">
              <span>Cards Played:</span>
              <span className="font-bold" data-testid="stat-cards-played">
                {cardsPlayed}
              </span>
            </div>
            <div className="flex justify-between items-center text-white/80">
              <span>Damage to Opponent Hero:</span>
              <span className="font-bold" data-testid="stat-damage-dealt">
                {damageDealtToOpponentHero}
              </span>
            </div>

            {/* Primary action button — "Play Again" (local) or "Back to
                lobby" (online); see `primaryAction`'s doc comment above. */}
            <button
              onClick={primaryAction.onClick}
              data-testid="game-over-primary-action"
              className={cn(
                "w-full py-4 rounded-lg font-bold text-xl transition-all duration-200",
                "shadow-lg hover:shadow-xl hover:scale-105",
                playerWon
                  ? "bg-gradient-to-b from-amber-500 to-amber-700 hover:from-amber-400 hover:to-amber-600 text-white"
                  : "bg-gradient-to-b from-blue-500 to-blue-700 hover:from-blue-400 hover:to-blue-600 text-white",
              )}
            >
              {primaryAction.label}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
