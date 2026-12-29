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
  /** The instanceId a just-rejected submit referenced (see game-board's
   * `submitCommand`), if any — that one card shakes briefly. */
  shakingInstanceId?: string | null;
  /** Called when the player wants to play `instanceId` — either
   * immediately (untargeted card) or to enter targeting mode (targeted
   * card); game-board decides which based on `card.requiresTarget`. */
  onActivateCard: (instanceId: string) => void;
  /** Called when the player clicks an unplayable card with a visible
   * `unplayableReason`, so the board can toast why. */
  onBlockedActivateCard?: (reason: string) => void;
}

/** Matches `hand-card.tsx`'s own hardcoded card width. */
export const HAND_CARD_WIDTH = 100;
/** The fan pitch (horizontal spacing between consecutive cards) used
 * whenever the hand is small enough that spacing this generously still
 * fits — matches this component's original fixed spacing. */
const MAX_CARD_PITCH = 32;
const HAND_SIDE_PADDING = 10;
/** Falls back to this before the container's real width is measured (or
 * in an environment with no layout, e.g. jsdom) — matches the fixed
 * `w-96` (384px) hand container `game-board.tsx` renders this inside. */
const DEFAULT_CONTAINER_WIDTH = 384;

/**
 * The horizontal spacing between consecutive fanned cards for a hand of
 * `cardCount`, inside a container `containerWidth` wide. Previously a
 * fixed 32px regardless of hand size, which overflowed the (also fixed)
 * hand container once the hand grew past ~7-8 cards (e.g. a 10-card hand:
 * last card's left edge alone would land at `10 + 9*32 = 298`, plus its
 * own 100px width, well past a 384px container). Shrinks the pitch (never
 * below what's needed, never above `MAX_CARD_PITCH`) so the whole fan
 * always fits, at the cost of more overlap for a bigger hand — exactly the
 * Hearthstone-style "hand gets tighter as it grows" behavior, not a
 * cosmetic nicety. Exported as a pure function specifically so this is
 * unit-testable without a real layout engine (jsdom has none).
 */
export function computeHandPitch(
  containerWidth: number,
  cardCount: number,
): number {
  if (cardCount <= 1) return MAX_CARD_PITCH;
  const available = Math.max(
    containerWidth - HAND_CARD_WIDTH - HAND_SIDE_PADDING * 2,
    0,
  );
  return Math.min(MAX_CARD_PITCH, available / (cardCount - 1));
}

export function DraggableHand({
  cards,
  awaitingTargetInstanceId,
  shakingInstanceId,
  onActivateCard,
  onBlockedActivateCard,
}: DraggableHandProps) {
  const [newCardId, setNewCardId] = useState<string | null>(null);
  const prevIdsRef = useRef<Set<string>>(
    new Set(cards.map((c) => c.instanceId)),
  );
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(DEFAULT_CONTAINER_WIDTH);

  // Re-measure whenever the container's actual size is available/changes
  // (e.g. a future non-fixed-width embed) — falls back to
  // DEFAULT_CONTAINER_WIDTH when ResizeObserver doesn't exist (jsdom) or
  // hasn't reported yet, rather than computing against a bogus 0px.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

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
  const pitch = computeHandPitch(containerWidth, cards.length);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full"
      data-testid="player-hand-cards"
    >
      {/* Hand Zone backdrop */}
      <div className="absolute inset-0 bg-slate-900/80 rounded-lg border-2 border-amber-800/50 backdrop-blur-sm shadow-2xl">
        <div className="absolute -top-4 left-2 text-amber-200/40 text-[9px] italic">
          Drag up or click to play
        </div>
      </div>

      {cards.map((card, index) => {
        const fanAngle = (index - mid) * 6;
        const fanOffsetY = Math.abs(index - mid) * 4;
        const initialX = HAND_SIDE_PADDING + index * pitch;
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
              isShaking={card.instanceId === shakingInstanceId}
              onActivate={() => onActivateCard(card.instanceId)}
              onBlockedActivate={onBlockedActivateCard}
            />
          </div>
        );
      })}
    </div>
  );
}
