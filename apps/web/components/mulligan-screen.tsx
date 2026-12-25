"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import type { HandCardViewModel } from "@/lib/viewModels";

interface MulliganScreenProps {
  hand: HandCardViewModel[];
  /** True once the human has already mulliganed (waiting on the AI/engine
   * to finish the mulligan phase) — shows a waiting state instead of the
   * toggle grid. */
  waiting: boolean;
  /** True while `useLocalMatch`'s animation queue is still resolving a
   * prior step — see N2 in the phase 3 review. `game-board.tsx` renders
   * this screen keyed off the animation-LAGGED `view.phase`, so there is a
   * real window where the lagged `waiting` is still `false` (the display
   * hasn't caught up to the human's own just-submitted Mulligan yet) even
   * though a second `Confirm` right now would only be rejected client-side
   * as `ANIMATING` (see `useLocalMatch.ts`). Disables Confirm the same as
   * `waiting` does, without changing the "Starting..."/waiting COPY, which
   * stays keyed to `waiting` alone. Optional (defaults to not-resolving)
   * so every existing caller/test that doesn't care about this window
   * keeps working unchanged. */
  resolving?: boolean;
  onConfirm: (keepInstanceIds: string[]) => void;
}

const rarityBorder: Record<string, string> = {
  common: "border-stone-400",
  rare: "border-blue-400",
  epic: "border-purple-400",
  legendary: "border-amber-300",
  mythic: "border-rose-300",
};

/**
 * Mulligan phase: the human's opening hand, each card toggleable between
 * "keep" (default) and "replace". Confirm submits `Mulligan{keepInstanceIds}`
 * — the engine redraws every card NOT in that list. The AI's own mulligan
 * runs automatically inside `createLocalMatch`/`localMatch.ts`; nothing
 * here waits on it directly, `waiting` just covers the brief window between
 * this submit and the phase actually advancing to `main`.
 */
export function MulliganScreen({
  hand,
  waiting,
  resolving = false,
  onConfirm,
}: MulliganScreenProps) {
  const [replacing, setReplacing] = useState<Set<string>>(new Set());
  const confirmDisabled = waiting || resolving;

  const toggle = (instanceId: string) => {
    setReplacing((prev) => {
      const next = new Set(prev);
      if (next.has(instanceId)) next.delete(instanceId);
      else next.add(instanceId);
      return next;
    });
  };

  const keepInstanceIds = hand
    .map((c) => c.instanceId)
    .filter((id) => !replacing.has(id));

  return (
    <div
      className="fixed inset-0 bg-black/85 backdrop-blur-sm flex items-center justify-center z-50"
      data-testid="mulligan-screen"
    >
      <div className="max-w-2xl w-full mx-4 text-center">
        <h2 className="text-3xl font-bold text-amber-200 mb-2">Mulligan</h2>
        <p className="text-amber-100/70 mb-6">
          {waiting
            ? "Waiting for the match to start..."
            : "Click a card to mark it for replacement, then confirm."}
        </p>

        <div className="flex items-center justify-center gap-4 mb-8 flex-wrap">
          {hand.map((card) => {
            const isReplacing = replacing.has(card.instanceId);
            return (
              <button
                key={card.instanceId}
                type="button"
                disabled={waiting}
                onClick={() => toggle(card.instanceId)}
                data-testid="mulligan-card"
                data-replacing={isReplacing}
                className={cn(
                  "relative w-24 h-36 rounded-lg overflow-hidden border-2 shadow-xl transition-all",
                  rarityBorder[card.rarity] ?? "border-stone-400",
                  isReplacing ? "opacity-40 -translate-y-2" : "opacity-100",
                  !waiting && "hover:-translate-y-1 cursor-pointer",
                )}
              >
                {card.image && card.image !== "/placeholder.jpg" ? (
                  <img
                    src={card.image}
                    alt={card.name}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-purple-900/40 via-indigo-900/30 to-violet-950/40 flex items-center justify-center text-4xl opacity-30">
                    👻
                  </div>
                )}
                <div className="absolute inset-x-0 bottom-0 bg-black/70 py-0.5">
                  <p className="text-white text-[10px] font-semibold truncate px-1">
                    {card.name}
                  </p>
                </div>
                <div
                  className={cn(
                    "absolute top-1 right-1 px-1.5 py-0.5 rounded text-[9px] font-bold",
                    isReplacing
                      ? "bg-red-600 text-white"
                      : "bg-green-600 text-white",
                  )}
                >
                  {isReplacing ? "Replace" : "Keep"}
                </div>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="mulligan-confirm"
          disabled={confirmDisabled}
          onClick={() => onConfirm(keepInstanceIds)}
          className={cn(
            "px-8 py-3 rounded-xl font-bold text-lg uppercase tracking-wider transition-all border-2 shadow-xl",
            confirmDisabled
              ? "bg-stone-700 border-stone-600 text-stone-400 cursor-not-allowed"
              : "bg-gradient-to-b from-green-500 to-green-700 border-green-400 text-white hover:scale-105 active:scale-95",
          )}
        >
          {waiting ? "Starting..." : "Confirm"}
        </button>
      </div>
    </div>
  );
}
