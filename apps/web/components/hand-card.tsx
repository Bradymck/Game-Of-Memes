"use client";
import { useEffect, useRef, useState } from "react";
import type React from "react";

import { cn } from "@/lib/utils";
import type { HandCardViewModel } from "@/lib/viewModels";

interface HandCardProps {
  card: HandCardViewModel;
  /** True while this card is the pending target-select card (its
   * `requiresTarget` play has been started but no target chosen yet). */
  isAwaitingTarget?: boolean;
  fanAngle: number;
  fanOffsetY: number;
  /** Click/tap: plays immediately if `!card.requiresTarget`, otherwise
   * enters targeting mode for this card. Dragging up past the play
   * threshold calls this too, for a non-targeted card only. */
  onActivate?: () => void;
  /** Called when the player clicks an unplayable card that has an explicit
   * `unplayableReason` (e.g. a minion-only spell on an empty board), so the
   * board can surface why via toast without calling `onActivate`. */
  onBlockedActivate?: (reason: string) => void;
  /** True briefly after a submit playing this exact card was rejected —
   * see `game-board.tsx`'s `submitCommand`. */
  isShaking?: boolean;
}

const rarityGradient: Record<string, string> = {
  common: "from-stone-600 to-stone-800",
  rare: "from-blue-600 to-blue-800",
  epic: "from-purple-600 to-purple-800",
  legendary: "from-amber-500 to-amber-700",
  mythic: "from-rose-600 to-fuchsia-800",
};

const rarityBorder: Record<string, string> = {
  common: "border-stone-400",
  rare: "border-blue-400",
  epic: "border-purple-400",
  legendary: "border-amber-300",
  mythic: "border-rose-300",
};

const DRAG_PLAY_THRESHOLD_Y = -60;

export function HandCard({
  card,
  isAwaitingTarget = false,
  fanAngle,
  fanOffsetY,
  onActivate,
  onBlockedActivate,
  isShaking = false,
}: HandCardProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const startPosRef = useRef({ x: 0, y: 0 });
  const cardRef = useRef<HTMLDivElement>(null);
  const isPlayable = card.canPlay;

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      const deltaX = e.clientX - startPosRef.current.x;
      const deltaY = e.clientY - startPosRef.current.y;
      setDragOffset({ x: deltaX, y: deltaY });
    };

    const handleMouseUp = (e: MouseEvent) => {
      const deltaY = e.clientY - startPosRef.current.y;
      setIsDragging(false);
      setDragOffset({ x: 0, y: 0 });

      // Dragging up past the threshold acts like a click/activate — for a
      // targeted card this ENTERS targeting mode (matches the click path)
      // rather than playing blind, since there is no target under the
      // cursor at drop time.
      if (deltaY < DRAG_PLAY_THRESHOLD_Y && isPlayable) {
        onActivate?.();
      }
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isDragging, isPlayable, onActivate]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!isPlayable) return;
    e.preventDefault();
    startPosRef.current = { x: e.clientX, y: e.clientY };
    setIsDragging(true);
  };

  const handleClick = () => {
    if (isDragging) return;
    if (!isPlayable) {
      if (card.unplayableReason) onBlockedActivate?.(card.unplayableReason);
      return;
    }
    onActivate?.();
  };

  const getTransform = () => {
    if (isDragging) {
      return `translate(${dragOffset.x}px, ${dragOffset.y}px) rotate(0deg) scale(1.3)`;
    }
    if (isHovered || isAwaitingTarget) {
      const hoverAngle = fanAngle * 1.5;
      const hoverX = fanAngle * 3;
      return `rotate(${hoverAngle}deg) translateY(${fanOffsetY - 50}px) translateX(${hoverX}px) scale(1.15)`;
    }
    return `rotate(${fanAngle}deg) translateY(${fanOffsetY}px)`;
  };

  const ariaLabelParts = [
    card.name,
    `${card.manaCost} mana`,
    card.type === "Creature"
      ? `${card.attack} attack, ${card.health} health`
      : card.type,
    card.rarity,
  ];
  ariaLabelParts.push(isPlayable ? "playable" : "not playable");
  if (!isPlayable && card.unplayableReason) {
    ariaLabelParts.push(card.unplayableReason);
  }
  if (isAwaitingTarget) ariaLabelParts.push("choosing a target");

  return (
    <div
      ref={cardRef}
      role="button"
      tabIndex={isPlayable ? 0 : -1}
      aria-label={ariaLabelParts.join(", ")}
      aria-disabled={!isPlayable}
      title={!isPlayable ? card.unplayableReason : undefined}
      data-testid="hand-card"
      data-instance-id={card.instanceId}
      data-playable={isPlayable}
      data-requires-target={card.requiresTarget}
      className={cn(
        "absolute rounded-lg overflow-hidden select-none",
        "border-2 shadow-xl",
        rarityBorder[card.rarity],
        !isPlayable && "grayscale cursor-not-allowed brightness-75 saturate-50",
        isPlayable && !isDragging && "cursor-grab",
        isDragging && "cursor-grabbing",
        (isHovered || isAwaitingTarget) && "shadow-lg shadow-purple-500/30",
        isAwaitingTarget && "ring-4 ring-amber-400 ring-opacity-90",
        isShaking && "animate-shake",
      )}
      style={{
        width: 100,
        height: 150,
        transition: isDragging
          ? "none"
          : "transform 0.2s ease-out, z-index 0s, box-shadow 0.2s ease-out",
        transform: getTransform(),
        transformOrigin: "center 200px",
        zIndex: isDragging
          ? 200
          : isHovered || isAwaitingTarget
            ? 100
            : undefined,
      }}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleClick();
        }
      }}
      onMouseEnter={() => !isDragging && setIsHovered(true)}
      onMouseLeave={() => !isDragging && setIsHovered(false)}
    >
      {/* Non-color "playable" cue — the grayscale/opacity treatment on an
          unplayable card is color/filter-only otherwise. */}
      {isPlayable && (
        <div
          aria-hidden="true"
          className="absolute -top-1 -right-1 z-30 w-4 h-4 rounded-full bg-emerald-500 border border-white shadow"
        />
      )}
      {/* Card Background */}
      <div
        className={cn(
          "absolute inset-0 bg-gradient-to-b",
          rarityGradient[card.rarity],
        )}
      />

      {/* Mana Cost */}
      <div className="absolute top-1 left-1 w-6 h-6 rounded-full bg-gradient-to-b from-blue-400 to-blue-600 border-2 border-blue-300 flex items-center justify-center shadow-md">
        <span className="text-white font-bold text-sm">{card.manaCost}</span>
      </div>

      {/* Card Art */}
      <div className="absolute inset-0 rounded-lg overflow-hidden">
        {card.image && card.image !== "/placeholder.jpg" ? (
          <img
            src={card.image}
            alt={card.name}
            className="w-full h-full object-cover"
          />
        ) : (
          // Mystical ghost card fallback
          <div className="w-full h-full bg-gradient-to-br from-purple-900/40 via-indigo-900/30 to-violet-950/40 relative overflow-hidden">
            <div className="absolute inset-0 opacity-30">
              <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-24 h-24 rounded-full bg-purple-500/20 blur-xl animate-pulse" />
              <div
                className="absolute top-1/4 left-1/4 w-16 h-16 rounded-full bg-indigo-400/15 blur-lg animate-pulse"
                style={{ animationDelay: "0.5s" }}
              />
            </div>
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-5xl opacity-20">👻</div>
            </div>
          </div>
        )}
      </div>

      {/* Card Name */}
      <div className="absolute inset-x-0.5 bottom-5 bg-black/70 py-0.5">
        <p className="text-white font-semibold text-center truncate px-1 text-[9px]">
          {card.name}
        </p>
      </div>

      {!isPlayable && card.unplayableReason && (
        <div
          data-testid="hand-card-unplayable-reason"
          className="absolute inset-x-1 top-8 z-20 rounded bg-black/85 border border-amber-500/60 px-1 py-0.5 text-center text-[9px] font-bold leading-tight text-amber-200 pointer-events-none"
        >
          {card.unplayableReason}
        </div>
      )}

      {/* Stats (Spells/Artifacts without attack/health show nothing) */}
      {card.type === "Creature" && (
        <div className="absolute inset-x-1 bottom-0.5 flex justify-between">
          <div className="w-5 h-5 rounded-full bg-gradient-to-b from-yellow-400 to-yellow-600 border border-yellow-300 flex items-center justify-center">
            <span className="text-black font-bold text-[10px]">
              {card.attack}
            </span>
          </div>
          <div className="w-5 h-5 rounded-full bg-gradient-to-b from-red-500 to-red-700 border border-red-400 flex items-center justify-center">
            <span className="text-white font-bold text-[10px]">
              {card.health}
            </span>
          </div>
        </div>
      )}
      {card.type === "Artifact" && (
        <div className="absolute inset-x-1 bottom-0.5 flex justify-center">
          <div className="w-5 h-5 rounded-full bg-gradient-to-b from-slate-400 to-slate-600 border border-slate-300 flex items-center justify-center">
            <span className="text-white font-bold text-[10px]">
              {card.health ?? ""}
            </span>
          </div>
        </div>
      )}

      {/* Legendary/Mythic shine */}
      {(card.rarity === "legendary" || card.rarity === "mythic") && (
        <div className="absolute inset-0 legendary-shine pointer-events-none" />
      )}

      {/* Drag indicator */}
      {isDragging && (
        <div className="absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] font-bold bg-black/80 px-2 py-0.5 rounded">
          <span
            className={cn(
              dragOffset.y < DRAG_PLAY_THRESHOLD_Y
                ? "text-green-400"
                : "text-amber-400",
            )}
          >
            {dragOffset.y < DRAG_PLAY_THRESHOLD_Y
              ? card.requiresTarget
                ? "Release to choose target!"
                : "Release to play!"
              : "Drag up to play"}
          </span>
        </div>
      )}

      {isDragging && isPlayable && (
        <div
          className={cn(
            "absolute -inset-1 rounded-lg -z-10 blur-sm",
            dragOffset.y < DRAG_PLAY_THRESHOLD_Y
              ? "bg-green-400/40"
              : "bg-amber-400/30",
          )}
        />
      )}

      {isAwaitingTarget && (
        <div className="absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap text-[10px] font-bold bg-black/80 px-2 py-0.5 rounded text-amber-300">
          Choose a target...
        </div>
      )}
    </div>
  );
}
