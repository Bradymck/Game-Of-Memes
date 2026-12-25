"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { VTTDamageNumber } from "@/components/attack-effects";

interface HeroPortraitProps {
  health: number;
  armor?: number;
  mana?: number;
  maxMana?: number;
  isPlayer?: boolean;
  isTargetable?: boolean;
  onClick?: () => void;
  image?: string;
  /** Positive = damage taken, negative = healed — from the animation
   * queue's `damageByKey` (see `animationQueue.ts`), keyed
   * `` `hero:${playerId}` ``. */
  damageTaken?: number | null;
}

export function HeroPortrait({
  health,
  armor = 0,
  mana,
  maxMana,
  isPlayer = false,
  isTargetable = false,
  onClick,
  image,
  damageTaken,
}: HeroPortraitProps) {
  const [isShaking, setIsShaking] = useState(false);
  const [showDamage, setShowDamage] = useState<number | null>(null);
  const [showFlash, setShowFlash] = useState(false);

  // Trigger animations when damage is taken
  useEffect(() => {
    if (damageTaken && damageTaken !== 0) {
      const isDamage = damageTaken > 0;
      setShowDamage(damageTaken);
      setShowFlash(isDamage);
      if (isDamage) setIsShaking(true);

      setTimeout(() => setIsShaking(false), 300);
      setTimeout(() => setShowFlash(false), 200);
    }
  }, [damageTaken]);

  const ariaLabelParts = [
    isPlayer ? "Your hero" : "Opponent's hero",
    `${health} health`,
  ];
  if (armor > 0) ariaLabelParts.push(`${armor} armor`);
  if (isTargetable) ariaLabelParts.push("legal target");

  return (
    <div
      role="button"
      tabIndex={isTargetable ? 0 : -1}
      aria-label={ariaLabelParts.join(", ")}
      aria-disabled={!isTargetable}
      className={cn(
        "relative flex flex-col items-center",
        isTargetable && "cursor-pointer",
        isShaking && "animate-shake",
      )}
      onClick={onClick}
      onKeyDown={(e) => {
        if (!isTargetable) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick?.();
        }
      }}
      data-hero-target={!isPlayer ? "true" : undefined}
      data-player-hero={isPlayer ? "true" : undefined}
    >
      {/* Non-color legal-target cue, matching minion-portrait.tsx's own —
          the existing red ring is color-only. */}
      {isTargetable && (
        <div
          aria-hidden="true"
          className="absolute -top-1 -right-1 z-30 w-7 h-7 rounded-full bg-red-600 border-2 border-white flex items-center justify-center text-xs shadow"
        >
          🎯
        </div>
      )}
      {/* Hero Frame - Bigger! */}
      <div
        className={cn(
          "relative w-32 h-32 rounded-full overflow-hidden", // Bigger (was w-20 h-20)
          "border-4 border-amber-600",
          "shadow-xl shadow-black/50",
          isTargetable &&
            "ring-4 ring-red-500 ring-opacity-75 animate-pulse cursor-pointer",
        )}
      >
        {/* Inner gold ring */}
        <div className="absolute inset-1 rounded-full border-2 border-amber-400/50" />

        {/* Hero Image - ENS Avatar or mystical ghost */}
        <div className="absolute inset-2 rounded-full overflow-hidden bg-gradient-to-b from-purple-900 to-purple-950">
          {image ? (
            <img
              src={image}
              alt={isPlayer ? "Your Hero" : "Opponent"}
              className="w-full h-full object-cover"
              onError={(e) => {
                // Hide broken image, show mystical ghost instead
                (e.target as HTMLImageElement).style.display = "none";
              }}
            />
          ) : null}
          {/* Mystical ghost hero fallback - always rendered, shown when no image */}
          <div
            className={cn(
              "absolute inset-0 bg-gradient-to-br from-purple-800/60 via-indigo-900/50 to-violet-950/60",
              image && "hidden", // Hide if image is provided (will show if image fails to load)
            )}
          >
            {/* Swirly ethereal effect */}
            <div className="absolute inset-0 opacity-40">
              <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-24 h-24 rounded-full bg-purple-400/30 blur-2xl animate-pulse" />
              <div
                className="absolute top-1/4 left-1/4 w-16 h-16 rounded-full bg-indigo-300/20 blur-xl animate-pulse"
                style={{ animationDelay: "0.7s" }}
              />
            </div>
            {/* Hero ghost */}
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-5xl opacity-30">
                {isPlayer ? "🧙" : "👤"}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Health Shield */}
      <div className="absolute -bottom-2 left-1/2 -translate-x-1/2 flex items-end gap-1">
        <div className="relative">
          {/* Shield shape */}
          <div className="w-10 h-12 bg-gradient-to-b from-red-600 to-red-800 rounded-b-full border-2 border-red-400 shadow-lg flex items-center justify-center">
            <span className="text-white font-bold text-lg drop-shadow-md">
              {health}
            </span>
          </div>
        </div>
        {/* Armor badge, only when > 0 */}
        {armor > 0 && (
          <div
            className="relative -ml-1 mb-1"
            data-testid={isPlayer ? "player-armor" : "opponent-armor"}
            title={`${armor} armor`}
          >
            <div className="w-8 h-9 bg-gradient-to-b from-slate-400 to-slate-600 rounded-b-md border-2 border-slate-300 shadow-lg flex items-center justify-center">
              <span className="text-white font-bold text-xs drop-shadow-md">
                {armor}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Mana Display (only for player) */}
      {isPlayer && mana !== undefined && maxMana !== undefined && (
        <div className="absolute -bottom-2 -right-8 flex flex-col items-center gap-1">
          {/* Mana Crystals */}
          <div className="flex gap-0.5">
            {Array.from({ length: maxMana }, (_, i) => {
              const isFilled = i < mana;
              return (
                <div
                  key={i}
                  className={cn(
                    "w-3 h-3 rounded-full border transition-all",
                    isFilled
                      ? "bg-gradient-to-b from-blue-400 to-blue-600 border-blue-300 shadow-md shadow-blue-500/50"
                      : "bg-gradient-to-b from-gray-600 to-gray-800 border-gray-500",
                  )}
                />
              );
            })}
          </div>
          {/* Numeric Display */}
          <div className="w-10 h-10 rounded-full bg-gradient-to-b from-blue-500 to-blue-700 border-2 border-blue-300 shadow-lg flex items-center justify-center">
            <span className="text-white font-bold text-sm">
              {mana}/{maxMana}
            </span>
          </div>
        </div>
      )}

      {/* Damage Flash Overlay */}
      {showFlash && (
        <div className="absolute inset-0 bg-red-500/50 rounded-full animate-pulse pointer-events-none" />
      )}

      {/* VTT Damage Number */}
      {showDamage !== null && (
        <VTTDamageNumber
          damage={showDamage}
          onComplete={() => setShowDamage(null)}
        />
      )}
    </div>
  );
}
