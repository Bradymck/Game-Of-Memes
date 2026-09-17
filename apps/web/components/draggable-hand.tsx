"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { HandCard } from "@/components/hand-card";
import type { HandCardViewModel } from "@/lib/viewModels";

interface DraggableHandProps {
  cards: HandCardViewModel[];
  /** The instanceId currently awaiting a target choice (see game-board's
   * targeting-mode state), if any. */
  awaitingTargetInstanceId?: string | null;
  /** Called when the player wants to play `instanceId` — either
   * immediately (untargeted card) or to enter targeting mode (targeted
   * card); game-board decides which based on `card.requiresTarget`. */
  onActivateCard: (instanceId: string) => void;
}

export function DraggableHand({
  cards,
  awaitingTargetInstanceId,
  onActivateCard,
}: DraggableHandProps) {
  const [newCardId, setNewCardId] = useState<string | null>(null);
  const prevIdsRef = useRef<Set<string>>(
    new Set(cards.map((c) => c.instanceId)),
  );

  // Detect a newly-drawn card (an id present now that wasn't a moment ago)
  // to play a brief draw animation — purely cosmetic, does not affect the
  // fan layout below.
  useEffect(() => {
    const prevIds = prevIdsRef.current;
    const added = cards.find((c) => !prevIds.has(c.instanceId));
    if (added) {
      setNewCardId(added.instanceId);
      const timer = setTimeout(() => setNewCardId(null), 600);
      prevIdsRef.current = new Set(cards.map((c) => c.instanceId));
      return () => clearTimeout(timer);
    }
    prevIdsRef.current = new Set(cards.map((c) => c.instanceId));
  }, [cards]);

  const mid = (cards.length - 1) / 2;

  return (
    <div className="relative w-full h-full" data-testid="player-hand-cards">
      {/* Hand Zone backdrop */}
      <div className="absolute inset-0 bg-slate-900/80 rounded-lg border-2 border-amber-800/50 backdrop-blur-sm shadow-2xl">
        <div className="absolute -top-4 left-2 text-amber-200/40 text-[9px] italic">
          Drag up or click to play
        </div>
      </div>

      {cards.map((card, index) => {
        const fanAngle = (index - mid) * 6;
        const fanOffsetY = Math.abs(index - mid) * 4;
        const initialX = 10 + index * 32;
        const isNewCard = card.instanceId === newCardId;

        return (
          <div
            key={card.instanceId}
            className={cn(isNewCard && "animate-card-draw")}
            style={{ position: "absolute", left: initialX, top: 8 }}
          >
            <HandCard
              card={card}
              fanAngle={fanAngle}
              fanOffsetY={fanOffsetY}
              isAwaitingTarget={card.instanceId === awaitingTargetInstanceId}
              onActivate={() => onActivateCard(card.instanceId)}
            />
          </div>
        );
      })}
    </div>
  );
}
