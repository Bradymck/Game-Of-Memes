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
  submit: (command: Command) => SubmitResult;
  /** Computed against the AUTHORITATIVE state every render — matches what
   * `submit()` will actually accept even if the displayed view is still
   * mid-animation a step or two behind. */
  legalCommands: Command[];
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

  useEffect(() => {
    const created = buildInstance(initialOptionsRef.current);
    setInstance(created);
    return () => created.queue.dispose();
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
    (command: Command): SubmitResult => {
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
      return instance.match.submit(command);
    },
    [instance],
  );

  const restart = useCallback((options?: LocalMatchOptions) => {
    setLatestEvents([]);
    setInstance((prev) => {
      prev?.queue.dispose();
      const next = buildInstance(options ?? initialOptionsRef.current);
      return next;
    });
  }, []);

  return {
    ready: instance !== null,
    view: animation?.view,
    events: latestEvents,
    animation,
    submit,
    legalCommands: instance ? instance.match.getLegalCommands() : [],
    matchId: instance?.match.getView().matchId,
    seed: instance?.match.seed,
    restart,
  };
}
