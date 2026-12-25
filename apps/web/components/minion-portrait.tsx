"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { AttackEffect, VTTDamageNumber } from "@/components/attack-effects";
import type { MinionViewModel, RarityKey } from "@/lib/viewModels";

interface MinionPortraitProps {
  minion: MinionViewModel;
  /** This minion is the currently-selected attacker. */
  isSelectedAttacker?: boolean;
  /** A targeting mode (attack or a targeted spell/battlecry) is active AND
   * this minion is one of its legal targets — computed by game-board via
   * `isLegalFromView`/`buildCandidates`, never re-derived here. */
  isLegalTarget?: boolean;
  /** A targeting mode is active at all (dims minions that aren't legal
   * targets, whether or not this one is). */
  isTargetingActive?: boolean;
  onClick?: () => void;
  /** Positive = damage, negative = heal, from the animation queue. */
  damageTaken?: number | null;
  isAttacking?: boolean;
  isDying?: boolean;
  isEntering?: boolean;
  /** True briefly after a submit referencing this minion (as an attacker)
   * was rejected — see `game-board.tsx`'s `submitCommand`. */
  isShaking?: boolean;
}

const rarityGlow: Record<RarityKey, string> = {
  common: "",
  rare: "shadow-blue-400/40",
  epic: "shadow-purple-400/50",
  legendary: "shadow-amber-400/60",
  mythic: "shadow-rose-400/60",
};

const rarityBorder: Record<RarityKey, string> = {
  common: "border-stone-500",
  rare: "border-blue-400",
  epic: "border-purple-400",
  legendary: "border-amber-400",
  mythic: "border-rose-400",
};

export function MinionPortrait({
  minion,
  isSelectedAttacker = false,
  isLegalTarget = false,
  isTargetingActive = false,
  onClick,
  damageTaken,
  isAttacking = false,
  isDying = false,
  isEntering = false,
  isShaking = false,
}: MinionPortraitProps) {
  const [showDamage, setShowDamage] = useState<number | null>(null);
  const [showImpact, setShowImpact] = useState(false);

  useEffect(() => {
    if (damageTaken && damageTaken !== 0) {
      setShowDamage(damageTaken);
      if (damageTaken > 0) {
        setShowImpact(true);
        const timer = setTimeout(() => setShowImpact(false), 400);
        return () => clearTimeout(timer);
      }
    }
  }, [damageTaken]);

  const canBeClicked = minion.canAttack || (isTargetingActive && isLegalTarget);

  const ariaLabelParts = [
    minion.name,
    `${minion.attack} attack`,
    `${minion.health} health`,
  ];
  if (minion.keywords.includes("Taunt")) ariaLabelParts.push("Taunt");
  if (isTargetingActive) {
    ariaLabelParts.push(isLegalTarget ? "legal target" : "not a legal target");
  } else if (minion.canAttack) {
    ariaLabelParts.push("can attack");
  }

  function activate(): void {
    if (canBeClicked) onClick?.();
  }

  return (
    <div
      role="button"
      tabIndex={canBeClicked ? 0 : -1}
      aria-label={ariaLabelParts.join(", ")}
      aria-disabled={!canBeClicked}
      className={cn(
        "relative transition-all duration-200 group",
        minion.canAttack && "cursor-grab hover:scale-110",
        isSelectedAttacker && "scale-110",
        !canBeClicked && "cursor-default",
        canBeClicked && "cursor-pointer",
        isAttacking && "animate-attack",
        isDying && "animate-death-dissolve pointer-events-none",
        isEntering && "animate-card-draw",
        isShaking && "animate-shake",
        isTargetingActive && !isLegalTarget && "opacity-40 saturate-50",
      )}
      onClick={(e) => {
        e.stopPropagation();
        activate();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          activate();
        }
      }}
      data-minion-id={minion.instanceId}
      data-testid="minion"
      data-can-attack={minion.canAttack}
    >
      {/* Non-color legal-target cue (a color-only ring is not enough) —
          only rendered while a target is actually being chosen. */}
      {isTargetingActive && isLegalTarget && (
        <div
          aria-hidden="true"
          className="absolute -top-2 -right-2 z-30 w-6 h-6 rounded-full bg-red-600 border-2 border-white flex items-center justify-center text-[10px] shadow"
        >
          🎯
        </div>
      )}
      {/* Card Frame */}
      <div
        className={cn(
          "relative w-24 h-34 rounded-lg overflow-hidden",
          "border-2 shadow-lg",
          rarityBorder[minion.rarity],
          rarityGlow[minion.rarity] && `shadow-xl ${rarityGlow[minion.rarity]}`,
          isSelectedAttacker && "ring-4 ring-green-400 ring-opacity-80",
          isTargetingActive &&
            isLegalTarget &&
            "ring-4 ring-red-600 ring-opacity-90 animate-pulse",
          minion.canAttack && !isSelectedAttacker && "ring-2 ring-green-500/50",
          minion.divineShieldActive &&
            "ring-2 ring-yellow-200 shadow-yellow-200/70",
          minion.frozen && "brightness-90",
        )}
      >
        {isDying && (
          <div className="absolute inset-0 z-50 pointer-events-none animate-burn-overlay">
            <div className="absolute inset-0 bg-gradient-radial from-transparent via-orange-600/60 to-red-900/90" />
          </div>
        )}
        {minion.frozen && (
          <div className="absolute inset-0 z-40 pointer-events-none bg-sky-400/30 mix-blend-screen" />
        )}
        <div className="absolute inset-0.5 rounded-lg border border-amber-500/20" />

        {minion.image && minion.image !== "/placeholder.jpg" ? (
          <img
            src={minion.image}
            alt={minion.name}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-purple-900/40 via-indigo-900/30 to-violet-950/40 relative overflow-hidden">
            <div className="absolute inset-0 opacity-30">
              <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-32 h-32 rounded-full bg-purple-500/20 blur-2xl animate-pulse" />
            </div>
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-6xl opacity-20">👻</div>
            </div>
          </div>
        )}

        {(minion.rarity === "legendary" || minion.rarity === "mythic") && (
          <div className="absolute inset-0 legendary-shine pointer-events-none" />
        )}
      </div>

      {/* Keyword badges (top-left, stacked) */}
      <div className="absolute -top-1 -left-1 flex flex-col gap-0.5 z-20">
        {minion.keywords.includes("Taunt") && (
          <span
            title="Taunt"
            className="w-5 h-5 rounded-full bg-gradient-to-b from-slate-300 to-slate-500 border border-slate-100 flex items-center justify-center text-[10px] shadow"
          >
            🛡
          </span>
        )}
        {minion.divineShieldActive && (
          <span
            title="Divine Shield"
            className="w-5 h-5 rounded-full bg-gradient-to-b from-yellow-200 to-yellow-400 border border-yellow-100 flex items-center justify-center text-[10px] shadow"
          >
            ✨
          </span>
        )}
        {minion.frozen && (
          <span
            title="Frozen"
            className="w-5 h-5 rounded-full bg-gradient-to-b from-sky-300 to-sky-500 border border-sky-100 flex items-center justify-center text-[10px] shadow"
          >
            ❄
          </span>
        )}
        {minion.keywords.includes("Windfury") && (
          <span
            title="Windfury"
            className="w-5 h-5 rounded-full bg-gradient-to-b from-cyan-300 to-cyan-500 border border-cyan-100 flex items-center justify-center text-[10px] shadow"
          >
            ⚡
          </span>
        )}
        {minion.silenced && (
          <span
            title="Silenced"
            className="w-5 h-5 rounded-full bg-gradient-to-b from-gray-400 to-gray-600 border border-gray-200 flex items-center justify-center text-[10px] shadow"
          >
            🔇
          </span>
        )}
      </div>

      {/* Attack Stat */}
      <div className="absolute -bottom-1 -left-1 w-7 h-7 rounded-full bg-gradient-to-b from-yellow-400 to-yellow-600 border-2 border-yellow-300 flex items-center justify-center shadow-md">
        <span className="text-black font-bold text-sm">{minion.attack}</span>
      </div>

      {/* Health Stat */}
      <div className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-gradient-to-b from-red-500 to-red-700 border-2 border-red-400 flex items-center justify-center shadow-md">
        <span className="text-white font-bold text-sm">{minion.health}</span>
      </div>

      {isAttacking && (
        <AttackEffect
          type={
            minion.rarity === "common" || minion.rarity === "rare"
              ? "melee"
              : "spell"
          }
          rarity={minion.rarity === "mythic" ? "legendary" : minion.rarity}
          onComplete={() => {}}
        />
      )}

      {showImpact && (
        <AttackEffect
          type="ability"
          rarity={minion.rarity === "mythic" ? "legendary" : minion.rarity}
          onComplete={() => setShowImpact(false)}
        />
      )}

      {showDamage !== null && (
        <VTTDamageNumber
          damage={showDamage}
          isCritical={
            minion.rarity === "legendary" || minion.rarity === "mythic"
          }
          onComplete={() => setShowDamage(null)}
        />
      )}
    </div>
  );
}
