"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  CardDefinition,
  Command,
  MatchEvent,
  PlayerView,
} from "@gom/engine";
import { buildCandidates } from "@gom/ai";
import {
  createAnimationQueue,
  type AnimationQueue,
  type AnimationSnapshot,
} from "./animationQueue";
import {
  createGameClient,
  type GameClient,
  type GameClientStatus,
  type RejectionInfo,
} from "./gameClient";
import { getMatchServerWsUrl } from "./matchServerConfig";

export interface UseOnlineMatchOptions {
  matchId: string;
  /** The identity token to open the connection with — minted by `POST
   * /api/lobby/identity` (see that route's doc comment). */
  identityToken: string;
  /** The single-use match ticket from the lobby's `ready` response.
   * Optional (finding 11): omitted when this browser already knows it
   * consumed this exact ticket before (a page reload after an earlier
   * connection — see `app/play/online/page.tsx`'s `consumedTicketStorage
   * Key`), connecting identity-only from the start exactly like a
   * reconnect, since presenting the SAME single-use ticket twice would
   * just be rejected by the server as already-used. */
  ticket?: string;
  /** Re-mints a fresh identity token for a reconnect (the one above may
   * have expired by then) — typically a thin wrapper calling `POST
   * /api/lobby/identity` again. Always read from the LATEST render's
   * options (see this hook's mount-effect comment), so a parent
   * re-rendering with a new closure is honored on the next reconnect
   * without tearing down the whole connection. */
  getIdentityToken: () => Promise<string>;
  /** Defaults to `matchServerConfig.getMatchServerWsUrl()` — override only
   * for tests. */
  wsUrl?: string;
}

/** Client-only rejection codes `submit()` can return WITHOUT the command
 * ever reaching `GameClient.submit` (mirrors `useLocalMatch.ts`'s own
 * `ClientRejectionCode` pattern: a client-side gate, not one of `@gom/
 * protocol`'s wire `RejectedCode`s). `NOT_YOUR_TURN` here is detected from
 * the last-known `PlayerView` client-side, purely as an affordance gate —
 * the server re-checks the identical rule authoritatively regardless. */
export type OnlineClientRejectionCode =
  "ANIMATING" | "NOT_YOUR_TURN" | "DISCONNECTED";

export interface OnlineClientRejection {
  code: OnlineClientRejectionCode;
  message: string;
  commandType: Command["type"];
}

export type UseOnlineMatchSubmitResult =
  { ok: true } | { ok: false; error: OnlineClientRejection };

export interface UseOnlineMatchResult {
  /** The DISPLAYED (animation-lagged) view — `undefined` until the first
   * `welcome` arrives. Same contract as `useLocalMatch.ts`'s `view`. */
  view: PlayerView | undefined;
  /** The latest AUTHORITATIVE view (from the most recent `welcome`/
   * `resync`) — never animation-lagged. Same contract as `useLocalMatch.
   * ts`'s `authoritativeView`; `game-board.tsx` should read affordances
   * (mulligan state, hand contents to decide legality) from this, never
   * `view`. */
  authoritativeView: PlayerView | undefined;
  animation: AnimationSnapshot | undefined;
  /** Refuses client-side (see `OnlineClientRejection` above) without ever
   * reaching the socket while animating, while it isn't this seat's turn,
   * or while the connection isn't `"open"`. */
  submit: (command: Command) => UseOnlineMatchSubmitResult;
  /**
   * Every currently-legal command FOR THIS CLIENT'S OWN VIEW, via `@gom/
   * ai`'s `buildCandidates(authoritativeView)` — NOT the server's
   * exhaustive, authoritative `legalCommands(state, ...)` the way `use
   * LocalMatch.legalCommands` is (this client only ever holds a
   * `PlayerView`, never `MatchState`; see the plan's client contract).
   * Every candidate `buildCandidates` returns is already proven legal via
   * `isLegalFromView` internally (see `@gom/ai/src/candidates.ts`) before
   * it's ever included, so this is safe to use exactly like `useLocalMatch.
   * legalCommands` for `apps/web/lib/targeting.ts`/`viewModels.ts`'s
   * existing `legalCommands: Command[]` parameter — both already accept
   * either source (see `targeting.ts`'s own doc comment) — but it is a
   * PREDICTION of what the server will accept, not a guarantee: the
   * server's own `applyCommand` is the only real authority, and a
   * `rejected` message (see `rejection` below) is always possible even
   * for a command that appeared here.
   */
  legalCommands: Command[];
  status: GameClientStatus;
  /** The active phase's current turn/mulligan deadline (ms epoch), or
   * `null` when none is running — see `@gom/protocol`'s `serverMessage.ts`
   * doc comment. Updated from both `welcome`/`resync` and `events`. */
  deadlineAt: number | null;
  /** The most recent `rejected` message from the server, or `null`. Not
   * auto-cleared — a consumer that wants a "toast that goes away" should
   * clear it (e.g. `setTimeout` in the component) rather than expect this
   * hook to guess a timeout. */
  rejection: RejectionInfo | null;
  matchId: string;
  disconnect: () => void;
  /** Phase 2c: server-derived pending-card definitions accumulated from
   * every `welcome`/`resync` — merge into the local card registry (e.g.
   * `lib/decks.ts`'s `fullCatalogRegistry(extraDefinitions)`) so a
   * pending card (this seat's own, OR the opponent's) renders correctly
   * even when this wallet never resolved it via `/api/collection`. `{}`
   * for the common case (no pending cards in this match). */
  definitions: Record<string, CardDefinition>;
}

/**
 * React hook wrapping `createGameClient` (`gameClient.ts`) — the online
 * counterpart to `useLocalMatch.ts`, deliberately mirroring its return
 * shape (`view`/`authoritativeView`/`animation`/`submit`/`legalCommands`)
 * so `game-board.tsx` (stage 4b2) can render either without a separate
 * code path per source.
 *
 * PAIRING EVENTS WITH A VIEW: `GameClient`'s `onEvents` fires with
 * projected `MatchEvent[]` but no `PlayerView` (see `gameClient.ts`'s own
 * doc comment on why — the wire's `events` message never carries one).
 * `apps/web/lib/animationQueue.ts`'s `push({view, events})` needs both
 * together to animate a step and then flip the displayed view to the
 * state that produced it. This hook bridges the two by keeping a small
 * FIFO of pending event batches (`pendingEventBatchesRef`) and requesting
 * exactly one `resync()` at a time: the first `onEvents` call while the
 * queue is empty triggers a `resync()`.
 *
 * Finding 2 (pair views by serverSeq, not FIFO position): the `onView`
 * that eventually answers that `resync()` DRAINS THE ENTIRE pending
 * queue at once — every batch queued between the `resync()` request and
 * its reply — and pushes ONE combined step `{view, events: allOfThem}`,
 * rather than shifting one batch off per `onView` call and chaining a
 * fresh `resync()` for each leftover. This is provably correct given
 * `gameClient.ts`'s own per-message dedup (its `"events"` case drops
 * anything already fully covered by `highestSeenServerSeq`): the match
 * server (a single Durable Object) only ever produces a broadcast AFTER
 * committing the state change that caused it, and only ever answers a
 * `resync()` with whatever is CURRENTLY committed — so any batch this
 * client has received by the time a `resync()` reply arrives is
 * necessarily already reflected in that reply's view. Concatenating
 * (rather than discarding) whatever accumulated during the round trip
 * both merges same-connection events in the order they arrived (already
 * server order) and removes the multi-resync race the old one-batch-at-
 * a-time design had, where a SECOND immediately-requested `resync()`
 * could return the exact same already-current state a moment later and
 * get mispaired with a DIFFERENT, older batch than the one that produced
 * it. This never runs `applyCommand` or any other rule locally — every
 * `view` paired with a step is the server's own, fetched fresh; the
 * client only decides which already-server-computed view belongs next to
 * which already-server-computed events.
 *
 * Finding 6 (fast-forward on a large tail): a combined batch bigger than
 * `FAST_FORWARD_EVENT_THRESHOLD` — which in practice only happens for a
 * reconnect/backfill `since` reply (see `gameClient.ts`'s "welcome" case)
 * or several live batches that piled up during one round trip, never a
 * single ordinary live move — is pushed with `immediate: true` (see
 * `animationQueue.ts`'s doc comment): the view jumps straight to the
 * authoritative state with no per-event animation, so a reconnecting
 * player is never locked out of acting (even on their own turn) waiting
 * for a serial replay to finish, and `matchStats`/`matchEndReason` are
 * still recomputed from the FULL combined event list either way.
 */
const FAST_FORWARD_EVENT_THRESHOLD = 5;
export function useOnlineMatch(
  options: UseOnlineMatchOptions,
): UseOnlineMatchResult {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [authoritativeView, setAuthoritativeView] = useState<PlayerView>();
  const [status, setStatus] = useState<GameClientStatus>("idle");
  const [deadlineAt, setDeadlineAt] = useState<number | null>(null);
  const [rejection, setRejection] = useState<RejectionInfo | null>(null);
  const [queue, setQueue] = useState<AnimationQueue | null>(null);
  /** Phase 2c: server-derived pending-card definitions, accumulated
   * across every `welcome`/`resync` this connection has seen (a
   * reconnect's fresh `welcome` re-sends the same match-wide set, so
   * merging — never replacing — is a safe no-op for the common case and
   * correctly retains a definition a LATER `resync` happens to omit for
   * any reason). See `gameClient.ts`'s `ViewMeta.definitions` doc
   * comment. */
  const [definitions, setDefinitions] = useState<
    Record<string, CardDefinition>
  >({});

  const queueRef = useRef<AnimationQueue | null>(null);
  const clientRef = useRef<GameClient | null>(null);
  const pendingEventBatchesRef = useRef<MatchEvent[][]>([]);

  useEffect(() => {
    const initial = optionsRef.current;
    const client = createGameClient({
      wsUrl: initial.wsUrl ?? getMatchServerWsUrl(),
      matchId: initial.matchId,
      identityToken: initial.identityToken,
      ticket: initial.ticket,
      // Always the LATEST closure, not the one captured at mount — a
      // rotated `getIdentityToken` (e.g. after a parent component re-
      // fetched its own session) is honored on the NEXT reconnect
      // attempt without needing to tear down and recreate this whole
      // effect.
      getIdentityToken: () => optionsRef.current.getIdentityToken(),
      onStatus: setStatus,
      onRejected: setRejection,
      onView: (view: PlayerView, meta) => {
        setAuthoritativeView(view);
        setDeadlineAt(meta.deadlineAt);
        if (meta.definitions) {
          setDefinitions((prev) => ({ ...prev, ...meta.definitions }));
        }

        let q = queueRef.current;
        if (!q) {
          q = createAnimationQueue(view);
          queueRef.current = q;
          setQueue(q);
        }

        // Finding 2: drain the ENTIRE pending queue at once (see this
        // file's doc comment for why that's correct) instead of shifting
        // one batch and chaining a fresh resync() per leftover.
        const pending = pendingEventBatchesRef.current;
        if (pending.length > 0) {
          pendingEventBatchesRef.current = [];
          const events = pending.flat();
          // Finding 6: fast-forward a large combined tail instead of
          // animating it — see this file's doc comment and
          // `animationQueue.ts`'s `AnimationStep.immediate`.
          q.push({
            view,
            events,
            immediate: events.length > FAST_FORWARD_EVENT_THRESHOLD,
          });
        } else {
          // No events to pair (the very first `welcome`, or an
          // explicitly-requested resync with nothing new) — still push a
          // zero-event step so the queue's displayed view catches up
          // right away (an empty step resolves with no delay).
          q.push({ view, events: [] });
        }
      },
      onEvents: (events: MatchEvent[], meta) => {
        setDeadlineAt(meta.deadlineAt);
        const wasEmpty = pendingEventBatchesRef.current.length === 0;
        pendingEventBatchesRef.current.push(events);
        if (wasEmpty) clientRef.current?.resync();
      },
    });

    clientRef.current = client;
    client.connect();

    return () => {
      client.disconnect();
      clientRef.current = null;
      queueRef.current?.dispose();
      queueRef.current = null;
      pendingEventBatchesRef.current = [];
    };
    // Mount-once, exactly like `useLocalMatch.ts`'s identical effect (see
    // that file's doc comment): `matchId`/`identityToken`/`ticket`
    // identify ONE match/seat for this hook instance's whole lifetime — a
    // caller that needs a different match/seat should unmount and remount
    // (a fresh `key` on the consuming component), not expect this effect
    // to react to prop changes.
  }, []);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!queue) return () => {};
      return queue.subscribe(listener);
    },
    [queue],
  );
  const getSnapshot = useCallback((): AnimationSnapshot | undefined => {
    return queue?.getSnapshot();
  }, [queue]);
  const animation = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const submit = useCallback(
    (command: Command): UseOnlineMatchSubmitResult => {
      if (!queue || !clientRef.current) {
        return {
          ok: false,
          error: {
            code: "DISCONNECTED",
            message: "Not connected yet.",
            commandType: command.type,
          },
        };
      }
      if (queue.getSnapshot().resolving) {
        return {
          ok: false,
          error: {
            code: "ANIMATING",
            message:
              "Still animating the previous step: wait for it to finish before acting again.",
            commandType: command.type,
          },
        };
      }
      // `Concede` is deliberately EXCLUDED here — `@gom/engine`'s own
      // `checkConcede` (`packages/engine/src/rules/predicates.ts`) has no
      // turn-based restriction at all (only "does this player exist" and
      // "is the match already over"), the same way a real player can
      // surrender on the opponent's turn. This client-side affordance gate
      // existed to stop an obviously-doomed `PlayCard`/`Attack`/`EndTurn`
      // from ever reaching the socket while it's not this seat's turn —
      // it must not ALSO block the one command that's legal regardless of
      // turn, or a stage 4b2 integration test proved exactly this: a
      // seat conceding mid-opponent's-turn got silently refused
      // client-side and the match never reached `MatchEnded` at all.
      if (
        command.type !== "Concede" &&
        authoritativeView?.phase === "main" &&
        authoritativeView.activePlayerId !== authoritativeView.you
      ) {
        return {
          ok: false,
          error: {
            code: "NOT_YOUR_TURN",
            message: "It is not your turn.",
            commandType: command.type,
          },
        };
      }
      if (status !== "open") {
        return {
          ok: false,
          error: {
            code: "DISCONNECTED",
            message: `Cannot submit while the connection is "${status}".`,
            commandType: command.type,
          },
        };
      }
      const result = clientRef.current.submit(command);
      if (!result.ok) {
        return {
          ok: false,
          error: {
            code: "DISCONNECTED",
            message: result.reason,
            commandType: command.type,
          },
        };
      }
      return { ok: true };
    },
    [queue, authoritativeView, status],
  );

  const disconnect = useCallback(() => {
    clientRef.current?.disconnect();
  }, []);

  return {
    view: animation?.view,
    authoritativeView,
    animation,
    submit,
    legalCommands: authoritativeView ? buildCandidates(authoritativeView) : [],
    status,
    deadlineAt,
    rejection,
    matchId: options.matchId,
    disconnect,
    definitions,
  };
}
