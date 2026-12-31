"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  Command,
  ContentRegistry,
  MatchEvent,
  PlayerView,
  Ruleset,
} from "@gom/engine";
import type { Difficulty } from "@gom/ai";
import {
  createLocalMatch,
  type LocalMatch,
  type SubmitResult,
} from "./localMatch";
import {
  createAnimationQueue,
  type AnimationQueue,
  type AnimationSnapshot,
} from "./animationQueue";

export interface LocalMatchOptions {
  playerDeck: string[];
  aiDeck: string[];
  registry: ContentRegistry;
  difficulty: Difficulty;
  seed?: string;
  ruleset?: Ruleset;
  contentVersion?: string;
}

/** Error codes that `submit()` can return WITHOUT ever forwarding the
 * command to `LocalMatch.submit` — i.e. not one of `@gom/engine`'s own
 * `EngineErrorCode`s, because the engine never saw the command at all. */
export type ClientRejectionCode = "ANIMATING";

export interface ClientRejection {
  code: ClientRejectionCode;
  message: string;
  commandType: Command["type"];
}

/** Same shape as `LocalMatch`'s own `SubmitResult`, widened to also allow
 * a client-only rejection (see `ClientRejection` above) that never reached
 * the authoritative match at all. */
export type UseLocalMatchSubmitResult =
  SubmitResult | { ok: false; error: ClientRejection };

interface MatchInstance {
  match: LocalMatch;
  queue: AnimationQueue;
}

function buildInstance(options: LocalMatchOptions): MatchInstance {
  const match = createLocalMatch(options);
  const queue = createAnimationQueue(match.getView());
  // `subscribe` immediately replays the full log built during
  // `createLocalMatch` (match start, plus the AI's own mulligan/opening
  // turn if it goes first) into the queue, so those are animated too.
  match.subscribe((view, events) => queue.push({ view, events }));
  return { match, queue };
}

export interface UseLocalMatchResult {
  /** False until the match has been created client-side — see this file's
   * top comment for why creation is deferred to an effect. */
  ready: boolean;
  /** The DISPLAYED (animation-lagged) view — see `animationQueue.ts`. */
  view: PlayerView | undefined;
  /** The most recent single step's events (human or one AI command) as of
   * the last render — a convenience snapshot, not an exhaustive log (see
   * `animationQueue.ts`'s doc comment on why exhaustive accumulation lives
   * in `animation.matchStats` instead, not here). */
  events: MatchEvent[];
  animation: AnimationSnapshot | undefined;
  /** Refuses client-side (see `ClientRejection`/`ANIMATING` above) WITHOUT
   * ever calling `LocalMatch.submit` while `animation.resolving` is true —
   * i.e. while the displayed `view` above is still lagging the
   * authoritative state a prior command already advanced. Without this, a
   * command built from the still-displayed (stale) board could be
   * evaluated against a board the player hasn't seen yet, or — since
   * `LocalMatch.submit` itself runs an entire AI turn synchronously to
   * completion — silently fast-forward through an additional full AI turn
   * the player never got to watch. See `game-board.tsx`'s own input-
   * blocking for the matching UI-level defense; this is the one that
   * actually can't be bypassed by any click racing an animation. */
  submit: (command: Command) => UseLocalMatchSubmitResult;
  /** Computed against the AUTHORITATIVE state every render — matches what
   * `submit()` will actually accept even if the displayed view is still
   * mid-animation a step or two behind. */
  legalCommands: Command[];
  /** The human's `PlayerView`, freshly computed from the AUTHORITATIVE
   * match state every render — same timing guarantee as `legalCommands`
   * above, never the animation-lagged `view`. Anything that reads hand/
   * phase data to decide whether a command is even worth attempting
   * (rather than to render what's currently on screen) should read this,
   * not `view` — e.g. `game-board.tsx`'s mulligan screen, which otherwise
   * can show a stale `hasMulliganed`/hand for a beat while a prior step is
   * still animating (see N2 in the phase 3 review). */
  authoritativeView: PlayerView | undefined;
  matchId: string | undefined;
  seed: string | undefined;
  restart: (options?: LocalMatchOptions) => void;
}

/**
 * React hook wrapping `createLocalMatch`.
 *
 * ANIMATION / DISPLAYED-VIEW APPROACH: `LocalMatch` (`localMatch.ts`) is
 * the authoritative match — every `submit()` call runs synchronously to a
 * stable point (the human's command, then the AI's whole driven turn if
 * it's now the AI's turn), firing one `subscribe` callback per
 * individually-applied command. This hook forwards every one of those
 * callbacks into an `AnimationQueue` (`animationQueue.ts`), which replays
 * them ONE AT A TIME with real client-side delays and only flips its own
 * `view` once a whole step's events have finished playing. Components
 * render `useLocalMatch(...).view` — the queue's lagging view — so a
 * human never sees a dead minion vanish before its dissolve animation
 * plays, even though the engine itself resolved combat instantly.
 * `legalCommands`, by contrast, is read straight off the AUTHORITATIVE
 * state on every render (matching exactly what a real `submit()` call
 * would accept right now), so affordances never disable an action the
 * server (or here, the local engine) would actually still allow.
 *
 * The match itself is created lazily inside an effect, not a `useState`
 * initializer, because `createLocalMatch` draws a real random seed
 * (`crypto.getRandomValues`) when none is supplied — creating it during
 * render would let a server-rendered pass and the client's hydration pass
 * each pick a different seed and disagree on the very first hand of
 * cards, a hydration mismatch. `apps/web/components/game-board.tsx`'s own
 * pre-existing `deckPositions` state uses the identical pattern for the
 * identical reason.
 */
export function useLocalMatch(
  initialOptions: LocalMatchOptions,
): UseLocalMatchResult {
  const [instance, setInstance] = useState<MatchInstance | null>(null);
  const [latestEvents, setLatestEvents] = useState<MatchEvent[]>([]);
  const initialOptionsRef = useRef(initialOptions);
  /** Mirrors `instance` outside React state so `restart()` can dispose the
   * PREVIOUS instance without reading it out of a `setState` updater — see
   * `restart`'s own comment for why building/disposing inside an updater
   * is the bug this exists to avoid. */
  const instanceRef = useRef<MatchInstance | null>(null);

  useEffect(() => {
    const created = buildInstance(initialOptionsRef.current);
    instanceRef.current = created;
    setInstance(created);
    return () => {
      // Disposes whatever `instanceRef.current` holds RIGHT NOW, not the
      // `created` instance this effect closed over at mount — those are
      // the same thing only if `restart()` (below) was never called. Once
      // it has been, `restart()` already disposed `created` itself and
      // moved `instanceRef.current` on to the new, still-live instance;
      // disposing the stale `created` again here (the bug this replaces)
      // is a harmless no-op that leaves the ACTUAL current instance's
      // timers/subscriptions running forever, since nothing else ever
      // disposes it — masked in practice only because every caller's
      // `onExit` happens to reload the whole page instead of merely
      // unmounting `GameBoard`.
      instanceRef.current?.queue.dispose();
      instanceRef.current = null;
    };
    // Deliberately runs once on mount only, from the ref captured at first
    // render — `restart()` below is the only supported way to build a new
    // match after that; this does not react to `initialOptions` identity
    // changing on every parent render.
  }, []);

  useEffect(() => {
    if (!instance) return;
    return instance.match.subscribe((_view, events) => setLatestEvents(events));
  }, [instance]);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!instance) return () => {};
      return instance.queue.subscribe(listener);
    },
    [instance],
  );
  const getSnapshot = useCallback((): AnimationSnapshot | undefined => {
    return instance?.queue.getSnapshot();
  }, [instance]);
  const animation = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const submit = useCallback(
    (command: Command): UseLocalMatchSubmitResult => {
      if (!instance) {
        return {
          ok: false,
          error: {
            code: "MATCH_OVER",
            message: "Match is not ready yet",
            commandType: command.type,
          },
        };
      }
      if (instance.queue.getSnapshot().resolving) {
        // Refused HERE, client-side — `instance.match.submit` (the
        // authoritative `LocalMatch`) is never called. See this field's
        // doc comment on `UseLocalMatchResult.submit` above.
        return {
          ok: false,
          error: {
            code: "ANIMATING",
            message:
              "Still animating the previous turn: wait for it to finish before acting again.",
            commandType: command.type,
          },
        };
      }
      return instance.match.submit(command);
    },
    [instance],
  );

  const restart = useCallback((options?: LocalMatchOptions) => {
    // Built OUTSIDE setState deliberately: `buildInstance` has real side
    // effects (draws a random seed when none is given, subscribes and
    // synchronously drives an opening AI turn, starts real animation-queue
    // timers) — running it inside a `setInstance(prev => ...)` updater
    // used to mean React StrictMode's dev-mode double-invoke of that
    // updater built TWO live match+queue instances from one restart()
    // call, silently leaking the discarded one's timers/subscriptions
    // since only the second call's return value ever became state (and
    // only ITS queue ever got disposed later). Building here and disposing
    // the previous instance via a plain ref — never read out of an
    // updater — makes `restart()` itself the only place side effects run,
    // exactly once per call, regardless of StrictMode.
    const next = buildInstance(options ?? initialOptionsRef.current);
    instanceRef.current?.queue.dispose();
    instanceRef.current = next;
    setLatestEvents([]);
    setInstance(next);
  }, []);

  return {
    ready: instance !== null,
    view: animation?.view,
    events: latestEvents,
    animation,
    submit,
    legalCommands: instance ? instance.match.getLegalCommands() : [],
    authoritativeView: instance?.match.getView(),
    matchId: instance?.match.getView().matchId,
    seed: instance?.match.seed,
    restart,
  };
}
