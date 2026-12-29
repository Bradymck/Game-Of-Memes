"use client";

import { useEffect, useRef, useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import type {
  Command,
  ContentRegistry,
  PlayerId,
  TargetRef,
} from "@gom/engine";
import type { Difficulty } from "@gom/ai";
import { HeroPortrait } from "@/components/hero-portrait";
import { MinionPortrait } from "@/components/minion-portrait";
import { DraggableHand } from "@/components/draggable-hand";
import { MulliganScreen } from "@/components/mulligan-screen";
import { GameOverScreen } from "@/components/game-over-screen";
import { ArcadeWalletButton } from "@/components/arcade-wallet-button";
import MemeBackground from "@/components/meme-background";
import { cn } from "@/lib/utils";
import type { MatchSession } from "@/lib/matchSession";
import type { GameClientStatus, RejectionInfo } from "@/lib/gameClient";
import { useCountdownLabel } from "@/lib/useCountdownLabel";
import {
  canAttackInstance,
  canPlayInstance,
  handCardActivationOutcome,
  heroClickOutcome,
  isLegalTarget as checkIsLegalTarget,
  unplayableReasonForCard,
  type TargetingState,
} from "@/lib/targeting";
import { showRejectionToast } from "@/lib/rejectionToast";
import {
  toArtifactViewModel,
  toGraveyardViewModel,
  toHandCardViewModel,
  toMinionViewModel,
} from "@/lib/viewModels";

export interface GameBoardProps {
  /** The match's data + actions, from EITHER `useLocalMatch` (solo) or
   * `useOnlineMatch` (PVP over `@gom/match`) — see `lib/matchSession.ts`
   * for the shared shape and why this component never calls either hook
   * itself anymore. */
  session: MatchSession;
  registry: ContentRegistry;
  onExit: () => void;
  /**
   * Local (solo) play ONLY — when present, this board is a practice match
   * against the AI: the middle bar shows the read-only difficulty badge
   * instead of the online connection pill/timer, and the end screen's
   * button is "Play Again" (calls `onPlayAgain`) instead of "Back to
   * lobby". Chosen once on the pre-match screen and displayed read-only
   * for the rest of this component's life — to change it, the player
   * leaves the match (returns to the pre-match screen) rather than
   * picking a new one mid-run. Online matches omit this entirely — see
   * `onPlayAgain`'s own doc comment for the online-mode counterpart.
   */
  difficulty?: Difficulty;
  /** Local (solo) play ONLY, required together with `difficulty` — Play
   * Again requests a brand new local match with the same deck/registry/
   * difficulty (the parent owns the actual `useLocalMatch().restart`
   * call; this component only ever asks for it). Online matches have no
   * restart-in-place for an authoritative match — omitting this (leaving
   * `difficulty` undefined too) is what makes the end screen offer "Back
   * to lobby" (-> `onExit`) instead, per the plan's "solo-only bits stay
   * local-only" rule. */
  onPlayAgain?: () => void;
}

/** How long a rejected click's shake animation holds on the offending
 * card/minion before clearing — matches `minion-portrait.tsx`'s existing
 * `showImpact` hold so a rejection reads as "about as fast as" a normal
 * impact flash, not a separate slower effect. */
const REJECTION_SHAKE_MS = 400;

const CONNECTION_STATUS_LABEL: Record<GameClientStatus, string> = {
  idle: "Connecting...",
  connecting: "Connecting...",
  open: "Connected",
  reconnecting: "Reconnecting...",
  evicted: "Disconnected",
  ended: "Match ended",
  closed: "Disconnected",
};

export function GameBoard({
  session,
  registry,
  onExit,
  difficulty,
  onPlayAgain,
}: GameBoardProps) {
  const { user } = usePrivy();

  const {
    view,
    animation,
    submit,
    legalCommands,
    authoritativeView,
    status,
    deadlineAt,
    rejection,
  } = session;

  // Online play only — `difficulty === undefined` is this component's one
  // signal for "this is a PVP match, not solo practice" (see
  // `GameBoardProps.difficulty`'s doc comment). Every online-only render
  // branch below keys off this, never off `session.status` directly, so a
  // local match is never accidentally affected by a `status` value that
  // just happens to be `undefined` for it too.
  const isOnline = difficulty === undefined;

  const [targeting, setTargeting] = useState<TargetingState>(null);
  /** The instanceId (hand card or attacking minion) a just-rejected command
   * referenced, briefly, so that card/minion can shake — see
   * `submitCommand` below. `null` when nothing is currently shaking. */
  const [shakeInstanceId, setShakeInstanceId] = useState<string | null>(null);

  const countdownLabel = useCountdownLabel(isOnline ? deadlineAt : undefined);

  // Random deck-back stack positions — client-only to avoid a hydration
  // mismatch (identical pattern to the pre-engine board).
  const [deckPositions, setDeckPositions] = useState(() =>
    Array.from({ length: 10 }, () => ({ rotation: 0, x: 0, y: 0 })),
  );
  useEffect(() => {
    setDeckPositions(
      Array.from({ length: 10 }, () => ({
        rotation: (Math.random() - 0.5) * 8,
        x: (Math.random() - 0.5) * 4,
        y: (Math.random() - 0.5) * 4,
      })),
    );
  }, []);

  // Cancel any pending targeting on Escape.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setTargeting(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Targeting is meaningless once the phase changes out from under it
  // (turn passed, match ended, etc.)
  useEffect(() => {
    if (view?.phase !== "main") setTargeting(null);
  }, [view?.phase]);

  // Online only: a wire-level `rejected` message (see
  // `lib/matchSession.ts`'s `rejection` doc comment) is asynchronous and
  // arrives outside any `submit()` call's own return value — surfaced as
  // the same toast a client-side rejection gets, deduped by object
  // identity so the same rejection object (re-rendered, not re-fired)
  // never toasts twice.
  const lastToastedRejectionRef = useRef<RejectionInfo | null>(null);
  useEffect(() => {
    if (!isOnline || !rejection) return;
    if (lastToastedRejectionRef.current === rejection) return;
    lastToastedRejectionRef.current = rejection;
    showRejectionToast({ code: rejection.code, message: rejection.reason });
  }, [isOnline, rejection]);

  // Gated on the AUTHORITATIVE `legalCommands` (fresh off the match's real
  // state every render), never on `view` — `view` is the animation-lagged
  // DISPLAYED state (see useLocalMatch.ts's doc comment), which can still
  // show a target as legal for a beat after the authoritative board (and
  // this hook's own `legalCommands`) already moved on.
  const isLegalTarget = (target: TargetRef): boolean =>
    checkIsLegalTarget(legalCommands, targeting, target);

  function shakeInstanceFor(command: Command): string | null {
    if (command.type === "PlayCard") return command.instanceId;
    if (command.type === "Attack") return command.attackerInstanceId;
    return null;
  }

  function submitCommand(command: Command) {
    const result = submit(command);
    if (!result.ok) {
      // Legality is gated by canPlay/canAttack/isLegalFromView before a
      // click can ever reach here, so a rejection means the underlying
      // state moved (e.g. an AI reaction, an opponent's move, or the
      // animation-gate refusing input mid-playback) between render and
      // click — rare, but real, so it gets real feedback rather than a
      // console-only warning nobody but a developer ever sees.
      showRejectionToast(result.error);
      const instanceId = shakeInstanceFor(command);
      if (instanceId) {
        setShakeInstanceId(instanceId);
        setTimeout(() => {
          setShakeInstanceId((current) =>
            current === instanceId ? null : current,
          );
        }, REJECTION_SHAKE_MS);
      }
    }
    setTargeting(null);
  }

  function handleActivateHandCard(instanceId: string) {
    // Decision (including the rejection reason) lives in `targeting.ts`'s
    // `handCardActivationOutcome` so it's testable without a `PrivyProvider`
    // — this component itself can't be rendered in a unit test (see
    // `rejectionToast.ts`'s doc comment). Refused HERE, client-side, same
    // as `submitCommand`'s own rejection path — without this, a stale/
    // lagged-view click on a card that's no longer playable (not enough
    // mana this instant, board just filled up, etc.) silently did nothing,
    // with no way for the player to tell the click even registered. See N3
    // in the phase 3 review.
    const outcome = handCardActivationOutcome(
      legalCommands,
      instanceId,
      authoritativeView ?? view,
    );
    if (outcome.kind === "rejected") {
      showRejectionToast(outcome);
      return;
    }
    if (!view) return;
    const card = view.self.hand.find((c) => c.instanceId === instanceId);
    if (!card) return;
    if (!card.requiresTarget) {
      submitCommand({
        type: "PlayCard",
        playerId: view.you,
        instanceId,
      });
      return;
    }
    setTargeting({ kind: "playCard", instanceId });
  }

  function handleMinionClick(minion: {
    instanceId: string;
    ownerId: string;
    canAttack: boolean;
  }) {
    if (!view) return;
    const targetRef: TargetRef = {
      kind: "minion",
      instanceId: minion.instanceId,
    };
    if (targeting) {
      if (isLegalTarget(targetRef)) {
        submitCommand(
          targeting.kind === "playCard"
            ? {
                type: "PlayCard",
                playerId: view.you,
                instanceId: targeting.instanceId,
                target: targetRef,
              }
            : {
                type: "Attack",
                playerId: view.you,
                attackerInstanceId: targeting.attackerInstanceId,
                target: targetRef,
              },
        );
        return;
      }
      if (minion.ownerId === view.you && minion.canAttack) {
        setTargeting(
          targeting.kind === "attack" &&
            targeting.attackerInstanceId === minion.instanceId
            ? null
            : { kind: "attack", attackerInstanceId: minion.instanceId },
        );
      }
      return;
    }
    if (minion.ownerId === view.you && minion.canAttack) {
      setTargeting({ kind: "attack", attackerInstanceId: minion.instanceId });
    }
  }

  function handleHeroClick(playerId: PlayerId) {
    if (!view) return;
    const targetRef: TargetRef = { kind: "hero", playerId };
    // Decision lives in `targeting.ts`'s `heroClickOutcome` for the same
    // reason `handleActivateHandCard` above delegates to
    // `handCardActivationOutcome` — testable without a `PrivyProvider`. A
    // hero click WHILE targeting is active is an attempted command (hit
    // this hero with the pending play/attack), not an idle click, so an
    // illegal target gets the same real feedback `submitCommand`'s own
    // rejections do, rather than silently doing nothing. An idle click
    // (nothing pending) stays a true no-op — see N3 in the phase 3 review.
    const outcome = heroClickOutcome(
      legalCommands,
      targeting,
      targetRef,
      authoritativeView ?? view,
    );
    if (outcome.kind === "idle") return;
    if (outcome.kind === "rejected") {
      showRejectionToast(outcome);
      return;
    }
    submitCommand(
      outcome.targeting.kind === "playCard"
        ? {
            type: "PlayCard",
            playerId: view.you,
            instanceId: outcome.targeting.instanceId,
            target: targetRef,
          }
        : {
            type: "Attack",
            playerId: view.you,
            attackerInstanceId: outcome.targeting.attackerInstanceId,
            target: targetRef,
          },
    );
  }

  function handleEndTurn() {
    if (!view) return;
    submitCommand({ type: "EndTurn", playerId: view.you });
  }

  function handleConcede() {
    if (!view) return;
    submitCommand({ type: "Concede", playerId: view.you });
  }

  function handleMulliganConfirm(keepInstanceIds: string[]) {
    if (!view) return;
    const result = submit({
      type: "Mulligan",
      playerId: view.you,
      keepInstanceIds,
    });
    if (!result.ok) showRejectionToast(result.error);
  }

  function handlePlayAgain() {
    // `difficulty` is a read-only prop here (see GameBoardProps' doc
    // comment) — Play Again always keeps whatever difficulty this match
    // started with; the parent owns the actual restart. Local-only: this
    // button only ever renders when `onPlayAgain` was provided (see the
    // `GameOverScreen` call below).
    onPlayAgain?.();
  }

  if (!view || !animation) {
    return (
      <main className="h-screen w-screen overflow-hidden bg-black flex items-center justify-center">
        <div className="text-white text-2xl animate-pulse">Loading game...</div>
      </main>
    );
  }

  const damageFor = (key: string): number | null =>
    animation.damageByKey.get(key) ?? null;

  // `resolving` is true from the moment a command is submitted until every
  // queued animation step has fully played — i.e. while `view` above is
  // still lagging the authoritative state that produced it (see
  // animationQueue.ts's doc comment). Gameplay input is blocked for the
  // whole board while this holds, not just End Turn, so a click can never
  // be interpreted against a board frame the player hasn't actually seen.
  const isResolving = animation.resolving;

  const handCards = view.self.hand.map((c) => {
    const playable = canPlayInstance(legalCommands, c.instanceId);
    return toHandCardViewModel(
      c,
      registry,
      playable,
      unplayableReasonForCard(authoritativeView ?? view, c, playable),
    );
  });
  /** For the mulligan screen ONLY — deliberately read off the AUTHORITATIVE
   * `authoritativeView`, never the animation-lagged `view` above, and
   * likewise for that screen's `waiting`/`resolving` props below. The
   * mulligan phase's own log replay (match creation, the AI's opening
   * mulligan) can leave `view` a step or two behind for a moment, which
   * used to let a second Confirm click land while the display just hadn't
   * caught up to the human's own already-submitted Mulligan yet — see N2
   * in the phase 3 review. */
  const mulliganHandCards = (authoritativeView ?? view).self.hand.map((c) =>
    toHandCardViewModel(
      c,
      registry,
      canPlayInstance(legalCommands, c.instanceId),
    ),
  );
  const selfBoard = view.self.board.map((m) =>
    toMinionViewModel(
      m,
      registry,
      canAttackInstance(legalCommands, m.instanceId),
    ),
  );
  const opponentBoard = view.opponent.board.map((m) =>
    toMinionViewModel(
      m,
      registry,
      canAttackInstance(legalCommands, m.instanceId),
    ),
  );
  const selfArtifact = view.self.artifact
    ? toArtifactViewModel(view.self.artifact, registry)
    : null;
  const opponentArtifact = view.opponent.artifact
    ? toArtifactViewModel(view.opponent.artifact, registry)
    : null;
  const selfGraveTop =
    view.self.graveyard.length > 0
      ? toGraveyardViewModel(
          view.self.graveyard[view.self.graveyard.length - 1]!,
          registry,
        )
      : null;
  const opponentGraveTop =
    view.opponent.graveyard.length > 0
      ? toGraveyardViewModel(
          view.opponent.graveyard[view.opponent.graveyard.length - 1]!,
          registry,
        )
      : null;

  const isPlayerTurn =
    view.phase === "main" && view.activePlayerId === view.you;
  const isWaitingForOpponent =
    isOnline &&
    view.phase === "main" &&
    !isPlayerTurn &&
    status === "open" &&
    !isResolving;

  return (
    <div
      className="relative w-full h-screen overflow-hidden"
      data-testid="game-board"
      data-resolving={isResolving}
      onClick={() => setTargeting(null)}
    >
      <MemeBackground />

      <div className="absolute inset-0 pt-8 pb-8 px-16 z-10">
        <div
          className={cn(
            "relative h-full max-w-7xl mx-auto rounded-3xl border-4 border-amber-900/40 bg-gradient-to-b from-emerald-950/30 to-slate-900/50 shadow-2xl backdrop-blur-sm overflow-hidden transition-opacity",
            // Blocks ALL gameplay input (clicks, drags) across the whole
            // board — hand, minions, heroes, End Turn/Concede — while the
            // displayed view is still animating a prior command. This is
            // the UI-level defense; the hook's own `submit` also refuses
            // client-side even if a click somehow got through (e.g. a
            // keyboard activation, which pointer-events-none does NOT
            // block on its own).
            isResolving && "pointer-events-none opacity-90",
          )}
        >
          {isResolving && (
            <div
              className="absolute top-3 left-1/2 -translate-x-1/2 z-40 px-3 py-1 rounded-full bg-black/70 border border-amber-700/50 text-amber-200/80 text-[11px] font-bold uppercase tracking-wider"
              data-testid="board-resolving-indicator"
            >
              Resolving...
            </div>
          )}
          {isWaitingForOpponent && (
            <div
              className="absolute top-3 left-1/2 -translate-x-1/2 z-40 px-3 py-1 rounded-full bg-black/70 border border-amber-700/50 text-amber-200/80 text-[11px] font-bold uppercase tracking-wider"
              data-testid="waiting-for-opponent-banner"
            >
              Waiting for opponent...
            </div>
          )}
          <div className="relative h-full grid grid-rows-[1fr_auto_1fr] grid-cols-[140px_1fr_140px] gap-4 p-8 z-20">
            {/* ===== TOP ROW: Opponent ===== */}
            <div className="row-start-1 col-start-1 flex flex-col items-center justify-start pt-4 gap-4">
              <div
                className="relative w-20 h-28"
                data-testid="opponent-deck-count"
                title={`${view.opponent.deckCount} cards`}
              >
                {deckPositions.map((pos, i) => (
                  <div
                    key={i}
                    className="absolute w-20 h-28 rounded-lg overflow-hidden shadow-lg bg-gradient-to-b from-purple-950 to-slate-900 border border-purple-700/50"
                    style={{
                      bottom: i * 1.5 + pos.y,
                      left: i * 0.5 + pos.x,
                      rotate: `${pos.rotation}deg`,
                      zIndex: 12 - i,
                    }}
                  />
                ))}
                <div className="absolute -bottom-2 -right-2 bg-black/80 text-amber-200 text-[10px] font-bold rounded-full w-6 h-6 flex items-center justify-center border border-amber-700">
                  {view.opponent.deckCount}
                </div>
              </div>
              <div className="w-20 h-28 rounded-lg border border-dashed border-purple-500/30 bg-purple-950/10 flex items-center justify-center shadow-lg overflow-hidden">
                {opponentGraveTop ? (
                  <img
                    src={opponentGraveTop.image}
                    alt={opponentGraveTop.name}
                    className="w-full h-full object-cover opacity-60"
                  />
                ) : (
                  <span className="text-purple-400/30 text-3xl">💀</span>
                )}
              </div>
            </div>

            <div
              className="row-start-1 col-start-2 flex flex-col items-center justify-start gap-4 pt-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div data-testid="opponent-health">
                <HeroPortrait
                  health={view.opponent.heroHealth}
                  armor={view.opponent.heroArmor}
                  isPlayer={false}
                  isTargetable={
                    targeting !== null &&
                    isLegalTarget({ kind: "hero", playerId: view.opponent.id })
                  }
                  onClick={() => handleHeroClick(view.opponent.id)}
                  damageTaken={damageFor(`hero:${view.opponent.id}`)}
                />
              </div>

              {opponentArtifact && (
                <div
                  className="px-2 py-1 rounded bg-slate-800/80 border border-slate-500/50 text-[10px] text-slate-200 flex items-center gap-1"
                  data-testid="opponent-artifact"
                >
                  <span className="font-bold">{opponentArtifact.name}</span>
                  {opponentArtifact.durabilityRemaining !== null && (
                    <span className="text-slate-400">
                      ({opponentArtifact.durabilityRemaining})
                    </span>
                  )}
                </div>
              )}

              <div
                className="flex items-center justify-center gap-3 min-h-[120px]"
                data-testid="opponent-field"
              >
                {opponentBoard.length === 0 ? (
                  <div className="text-amber-100/30 text-sm italic">
                    No minions
                  </div>
                ) : (
                  opponentBoard.map((minion) => (
                    <MinionPortrait
                      key={minion.instanceId}
                      minion={minion}
                      isLegalTarget={
                        targeting !== null &&
                        isLegalTarget({
                          kind: "minion",
                          instanceId: minion.instanceId,
                        })
                      }
                      isTargetingActive={targeting !== null}
                      onClick={() => handleMinionClick(minion)}
                      damageTaken={damageFor(minion.instanceId)}
                      isAttacking={animation.attackingInstanceIds.has(
                        minion.instanceId,
                      )}
                      isDying={animation.dyingInstanceIds.has(
                        minion.instanceId,
                      )}
                      isEntering={animation.enteringInstanceIds.has(
                        minion.instanceId,
                      )}
                    />
                  ))
                )}
              </div>
            </div>

            <div className="row-start-1 col-start-3 flex items-start justify-center pt-8">
              <div className="relative h-32 w-24" data-testid="opponent-hand">
                {Array.from({ length: view.opponent.handCount }, (_, i) => {
                  const mid = (view.opponent.handCount - 1) / 2;
                  const rotation = (mid - i) * 12;
                  const xOffset = (mid - i) * -8;
                  return (
                    <div
                      key={i}
                      className="absolute w-20 h-28 rounded-lg overflow-hidden shadow-lg bg-gradient-to-b from-purple-950 to-slate-900 border border-purple-700/50"
                      style={{
                        transform: `translateX(${xOffset}px) rotate(${rotation}deg)`,
                        transformOrigin: "bottom center",
                        zIndex: 4 - i,
                        top: i * 3,
                      }}
                    />
                  );
                })}
              </div>
            </div>

            {/* ===== MIDDLE ROW ===== */}
            <div
              className="row-start-2 col-span-3 h-16 flex items-center justify-center relative"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="absolute inset-x-12 h-1 bg-gradient-to-r from-transparent via-amber-500/60 to-transparent shadow-lg shadow-amber-500/30" />
              <div className="relative z-10 w-14 h-14 rounded-full bg-gradient-to-b from-amber-500 to-amber-800 border-3 border-amber-300 flex items-center justify-center shadow-xl">
                <span className="text-white text-2xl drop-shadow-lg">⚔️</span>
              </div>

              <div className="absolute left-8 flex flex-col items-start gap-1">
                {!isOnline ? (
                  <>
                    {/* Read-only for the life of this match — chosen on
                        the pre-match screen. Leave Match returns there to
                        pick a different one; Play Again keeps this one. */}
                    <span className="text-amber-200/60 text-xs uppercase tracking-wide font-bold">
                      AI Difficulty
                    </span>
                    <div
                      data-testid="difficulty-display"
                      className="px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider border-2 shadow-lg bg-gradient-to-b from-yellow-500 to-yellow-700 border-yellow-400 text-white"
                    >
                      {difficulty}
                    </div>
                  </>
                ) : (
                  <>
                    <span className="text-amber-200/60 text-xs uppercase tracking-wide font-bold">
                      Connection
                    </span>
                    <div className="flex items-center gap-2">
                      <div
                        data-testid="connection-status-pill"
                        data-status={status}
                        className={cn(
                          "px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider border-2 shadow-lg",
                          status === "open"
                            ? "bg-gradient-to-b from-green-600 to-green-800 border-green-400 text-white"
                            : status === "reconnecting"
                              ? "bg-gradient-to-b from-amber-600 to-amber-800 border-amber-400 text-white"
                              : status === "evicted"
                                ? "bg-gradient-to-b from-red-700 to-red-900 border-red-500 text-white"
                                : "bg-gradient-to-b from-stone-600 to-stone-800 border-stone-500 text-stone-200",
                        )}
                      >
                        {status
                          ? CONNECTION_STATUS_LABEL[status]
                          : "Connecting..."}
                      </div>
                      {countdownLabel && (
                        <div
                          data-testid="turn-countdown"
                          className="px-3 py-1.5 rounded-lg text-xs font-bold tabular-nums border-2 shadow-lg bg-gradient-to-b from-slate-700 to-slate-900 border-slate-500 text-amber-200"
                        >
                          {countdownLabel}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className="absolute right-8 flex items-center gap-2">
                <button
                  data-testid="concede-button"
                  onClick={handleConcede}
                  disabled={isResolving}
                  className={cn(
                    "px-4 py-3 rounded-xl font-bold text-xs uppercase tracking-wider border-2 shadow-xl",
                    isResolving
                      ? "bg-gradient-to-b from-stone-700 to-stone-900 border-stone-600 text-stone-500 cursor-not-allowed"
                      : "bg-gradient-to-b from-red-800 to-red-950 border-red-600 text-red-200 hover:scale-105 active:scale-95",
                  )}
                >
                  Concede
                </button>
                <button
                  data-testid="end-turn-button"
                  onClick={handleEndTurn}
                  disabled={!isPlayerTurn || isResolving}
                  className={cn(
                    "px-6 py-3 rounded-xl font-bold text-sm uppercase tracking-wider transition-all border-3 shadow-xl",
                    isPlayerTurn && !isResolving
                      ? "bg-gradient-to-b from-green-500 to-green-700 border-green-400 text-white hover:from-green-400 hover:to-green-600 hover:scale-105 active:scale-95"
                      : "bg-gradient-to-b from-stone-700 to-stone-900 border-stone-600 text-stone-500 cursor-not-allowed",
                  )}
                >
                  {isResolving
                    ? "Resolving..."
                    : isPlayerTurn
                      ? "End Turn"
                      : "Enemy Turn..."}
                </button>
              </div>
            </div>

            {/* ===== BOTTOM ROW: Player ===== */}
            <div className="row-start-3 col-start-1 flex flex-col items-center justify-end pb-4 gap-4">
              <div className="w-20 h-28 rounded-lg border border-dashed border-purple-500/30 bg-purple-950/10 flex items-center justify-center shadow-lg overflow-hidden">
                {selfGraveTop ? (
                  <img
                    src={selfGraveTop.image}
                    alt={selfGraveTop.name}
                    className="w-full h-full object-cover opacity-60"
                  />
                ) : (
                  <span className="text-purple-400/30 text-3xl">💀</span>
                )}
              </div>
              <div
                className="relative w-20 h-28"
                data-testid="player-deck-count"
                title={`${view.self.deckCount} cards`}
              >
                {deckPositions.map((pos, i) => (
                  <div
                    key={i}
                    className="absolute w-20 h-28 rounded-lg overflow-hidden shadow-lg bg-gradient-to-b from-amber-950 to-slate-900 border border-amber-700/50"
                    style={{
                      bottom: i * 1.5 + pos.y,
                      left: i * 0.5 + pos.x,
                      rotate: `${pos.rotation}deg`,
                      zIndex: 12 - i,
                    }}
                  />
                ))}
                <div className="absolute -bottom-2 -right-2 bg-black/80 text-amber-200 text-[10px] font-bold rounded-full w-6 h-6 flex items-center justify-center border border-amber-700">
                  {view.self.deckCount}
                </div>
              </div>
            </div>

            <div
              className="row-start-3 col-start-2 flex flex-col items-center justify-end gap-4 pb-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className={cn(
                  "flex items-center justify-center gap-3 min-h-[120px] w-full px-4 py-6 rounded-xl transition-all border-2 border-dashed",
                  targeting?.kind === "playCard"
                    ? "border-amber-400/60"
                    : "border-transparent",
                )}
                data-play-field="true"
                data-testid="player-field"
              >
                {selfBoard.length === 0 ? (
                  <div className="text-amber-100/30 text-sm italic">
                    No minions
                  </div>
                ) : (
                  selfBoard.map((minion) => (
                    <MinionPortrait
                      key={minion.instanceId}
                      minion={minion}
                      isSelectedAttacker={
                        targeting?.kind === "attack" &&
                        targeting.attackerInstanceId === minion.instanceId
                      }
                      isLegalTarget={
                        targeting !== null &&
                        isLegalTarget({
                          kind: "minion",
                          instanceId: minion.instanceId,
                        })
                      }
                      isTargetingActive={targeting !== null}
                      onClick={() => handleMinionClick(minion)}
                      damageTaken={damageFor(minion.instanceId)}
                      isAttacking={animation.attackingInstanceIds.has(
                        minion.instanceId,
                      )}
                      isDying={animation.dyingInstanceIds.has(
                        minion.instanceId,
                      )}
                      isEntering={animation.enteringInstanceIds.has(
                        minion.instanceId,
                      )}
                      isShaking={shakeInstanceId === minion.instanceId}
                    />
                  ))
                )}
              </div>

              {selfArtifact && (
                <div
                  className="px-2 py-1 rounded bg-slate-800/80 border border-slate-500/50 text-[10px] text-slate-200 flex items-center gap-1"
                  data-testid="player-artifact"
                >
                  <span className="font-bold">{selfArtifact.name}</span>
                  {selfArtifact.durabilityRemaining !== null && (
                    <span className="text-slate-400">
                      ({selfArtifact.durabilityRemaining})
                    </span>
                  )}
                </div>
              )}

              <div data-testid="player-health">
                <div data-testid="player-mana">
                  <HeroPortrait
                    health={view.self.heroHealth}
                    armor={view.self.heroArmor}
                    mana={view.self.mana}
                    maxMana={view.self.maxMana}
                    isPlayer
                    isTargetable={
                      targeting !== null &&
                      isLegalTarget({ kind: "hero", playerId: view.you })
                    }
                    onClick={() => handleHeroClick(view.you)}
                    image={
                      user?.wallet?.address
                        ? `https://metadata.ens.domains/mainnet/avatar/${user.wallet.address.toLowerCase()}`
                        : undefined
                    }
                    damageTaken={damageFor(`hero:${view.you}`)}
                  />
                </div>
              </div>
            </div>
          </div>

          <div
            className="absolute bottom-12 right-2 w-96 h-28 z-[100]"
            data-testid="player-hand"
            onClick={(e) => e.stopPropagation()}
          >
            <DraggableHand
              cards={handCards}
              awaitingTargetInstanceId={
                targeting?.kind === "playCard" ? targeting.instanceId : null
              }
              shakingInstanceId={shakeInstanceId}
              onActivateCard={handleActivateHandCard}
              onBlockedActivateCard={(message) =>
                showRejectionToast({ code: "NO_VALID_TARGET", message })
              }
            />
          </div>
        </div>
      </div>

      {animation.turnBanner && (
        <div className="absolute top-1/4 left-1/2 -translate-x-1/2 pointer-events-none z-50">
          <div className="bg-black/90 text-amber-200 px-8 py-4 rounded-xl border-2 border-amber-500 font-bold text-2xl shadow-2xl">
            {animation.turnBanner.playerId === view.you
              ? "Your Turn"
              : "Opponent's Turn"}
            <span className="block text-sm text-amber-200/60 text-center">
              Turn {animation.turnBanner.turnNumber}
            </span>
          </div>
        </div>
      )}

      {targeting && (
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none z-50">
          <div className="bg-red-900/95 text-red-100 px-6 py-3 rounded-xl border-2 border-red-500 font-bold text-base animate-pulse shadow-2xl">
            Choose a target (Esc to cancel)
          </div>
        </div>
      )}

      {view.phase === "mulligan" && (
        <MulliganScreen
          hand={mulliganHandCards}
          waiting={(authoritativeView ?? view).self.hasMulliganed}
          resolving={isResolving}
          onConfirm={handleMulliganConfirm}
        />
      )}

      {view.phase === "gameOver" && (
        <GameOverScreen
          winnerId={view.winnerId}
          youId={view.you}
          reason={animation.matchEndReason}
          turnNumber={view.turnNumber}
          cardsPlayed={animation.matchStats.cardsPlayedByYou}
          damageDealtToOpponentHero={
            animation.matchStats.damageDealtToOpponentHero
          }
          primaryAction={
            !isOnline && onPlayAgain
              ? { label: "Play Again", onClick: handlePlayAgain }
              : { label: "Back to lobby", onClick: onExit }
          }
        />
      )}

      {/* Online only: another connection took over this seat (a second tab/
          device, or this reconnect losing a race) — gameplay cannot
          continue from here, so this is a hard stop rather than a
          dismissible banner. */}
      {isOnline && status === "evicted" && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85"
          data-testid="connection-evicted-overlay"
        >
          <div className="bg-slate-900 border-2 border-red-600 rounded-xl p-8 max-w-md text-center text-white shadow-2xl">
            <h2 className="text-2xl font-bold mb-2">Session replaced</h2>
            <p className="text-white/70 mb-6">
              This seat connected from another tab or device. This session is no
              longer active.
            </p>
            <button
              data-testid="evicted-leave-button"
              onClick={onExit}
              className="px-6 py-3 rounded-xl font-bold uppercase tracking-wider border-2 shadow-xl bg-gradient-to-b from-red-800 to-red-950 border-red-600 text-red-200 hover:scale-105 active:scale-95"
            >
              Leave
            </button>
          </div>
        </div>
      )}

      {/* Online only: the socket dropped and a reconnect is in progress —
          the last-known board stays visible (dimmed) behind this, unlike
          the evicted overlay above, since a reconnect can still succeed. */}
      {isOnline && status === "reconnecting" && (
        <div
          className="absolute inset-0 z-[55] flex items-center justify-center bg-black/50 pointer-events-none"
          data-testid="connection-reconnecting-overlay"
        >
          <div className="bg-black/90 text-amber-200 px-6 py-4 rounded-xl border-2 border-amber-500 font-bold text-lg shadow-2xl">
            Reconnecting...
          </div>
        </div>
      )}

      <ArcadeWalletButton />

      <button
        data-testid="leave-match-button"
        onClick={(e) => {
          e.stopPropagation();
          onExit();
        }}
        className="absolute top-4 left-4 z-50 px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider bg-black/60 text-amber-200/80 border border-amber-800/50 hover:bg-black/80"
      >
        Leave Match
      </button>
    </div>
  );
}
