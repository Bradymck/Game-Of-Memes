"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { validateDeckAgainstFormat, type DeckFormat } from "@gom/content";
import { createRegistry } from "@gom/content";
import type { CardDefinition, ContentRegistry } from "@gom/engine";
import type {
  DeckEntry,
  LobbyStateResponse,
  ReadyResponse,
} from "@gom/protocol";
import { GameBoard } from "@/components/game-board";
import {
  buildCollectionDeck,
  fullCatalogRegistry,
  getStarterDeck,
} from "@/lib/decks";
import { getBuiltDeck } from "@/lib/deckStore";
import { mintIdentityToken, type MintedIdentity } from "@/lib/identityClient";
import { LobbyApiError, getLobby, joinLobby, readyLobby } from "@/lib/lobbyApi";
import {
  classifyLobbyPhase,
  consumedTicketStorageKey,
  decideLobbyUpdate,
  describeLobbyFailure,
  extractTicketJti,
  mySeat,
} from "@/lib/onlineLobby";
import { useCollection, type UseCollectionResult } from "@/lib/useCollection";
import { useOnlineMatch } from "@/lib/useOnlineMatch";
import { cn } from "@/lib/utils";

/**
 * Mirrors `apps/match`'s own `Lobby.ts` `ONLINE_FORMAT` exactly. Phase
 * 2c: `allowPending: true` — a pending card (a design resolved locally
 * but not yet in the published manifest) is now allowed online, verified
 * server-side by `resolvePending.ts` from the token reference
 * `lib/decks.ts`'s `buildCollectionDeck` attaches to it (copy: "verified
 * at match start"). This is a CLIENT-SIDE PREVIEW only — the match
 * server's own copy of this same format is still the actual authority;
 * nothing here weakens that.
 */
const ONLINE_FORMAT: DeckFormat = Object.freeze({
  name: "online",
  policy: "unrestricted",
  allowPending: true,
});

/**
 * Stage 4b2: the online lobby + match screen — `?room=<code>` auto-joins
 * (both the creator, redirected here right after `POST /lobby`, and a
 * joiner following a share link, go through the identical path below),
 * polls `GET /lobby/:code` until both seats are ready and the match has
 * started, then hands off to `useOnlineMatch` + the SAME `GameBoard`
 * `app/page.tsx`'s local `Match` renders (see `lib/matchSession.ts`).
 * Deck = a fresh starter-set sample for THIS seat (`lib/decks.ts`'s
 * `getStarterDeck`) — real collections/deck-building are Phase 5, per the
 * plan's Milestone B scope.
 */

const POLL_INTERVAL_MS = 1500;
/** Re-mints well under the identity route's 300s TTL — see
 * `app/api/lobby/identity/route.ts`'s doc comment — so a caller who sits
 * in the lobby a while never has its token expire out from under a poll
 * or the eventual `useOnlineMatch` connect. */
const IDENTITY_REFRESH_MS = 4 * 60 * 1000;
/** Finding 10: a single failed poll tick (a transient blip, one rate-
 * limited request) never tears down the lobby screen — but a NON-HTTP
 * failure (a raw network error/timeout, no `LobbyApiError` at all) or a
 * persistent 429 used to be swallowed silently FOREVER, leaving the
 * player staring at a frozen lobby screen with no feedback at all if
 * connectivity never recovered. After this many CONSECUTIVE failures,
 * show an honest error instead of polling on with nothing to show for
 * it. ~= 4 * 1.5s = 6s of total silence before surfacing anything. */
const MAX_CONSECUTIVE_POLL_FAILURES = 4;

function randomSeed(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type PageState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "lobby"; lobby: LobbyStateResponse }
  | {
      kind: "match";
      matchId: string;
      /** Finding 11: omitted when this browser already consumed this
       * exact ticket before — see `enterMatch` below. */
      ticket?: string;
      identityToken: string;
    };

function LoadingScreen({ label }: { label: string }) {
  return (
    <main className="h-screen w-screen overflow-hidden bg-black flex items-center justify-center">
      <div className="text-white text-2xl animate-pulse">{label}</div>
    </main>
  );
}

function readyResponseStarted(
  response: ReadyResponse,
): response is ReadyResponse & {
  status: "started";
  matchId: string;
  ticket: string;
} {
  return (
    response.status === "started" &&
    typeof response.matchId === "string" &&
    typeof response.ticket === "string"
  );
}

function OnlineMatchContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const roomCode = (searchParams.get("room") ?? "").trim().toUpperCase();

  const [state, setState] = useState<PageState>({ kind: "loading" });
  const [readying, setReadying] = useState(false);

  /** The connected wallet's real collection, if any — used to offer this
   * seat's built/collection deck instead of a plain starter sample (stage
   * 2b). Note: THIS seat's identity (`identityRef` below) is a dev-guest
   * session unrelated to this wallet — see the UI note rendered in the
   * lobby screen further down. */
  const collection = useCollection();
  const collectionRef = useRef<UseCollectionResult>(collection);
  useEffect(() => {
    collectionRef.current = collection;
  }, [collection]);

  /** The most recently minted identity — refreshed on a timer and on
   * every `useOnlineMatch` reconnect (via `getIdentityToken` below).
   * `.current.token` is always the freshest value available; polling and
   * the ready button read it directly rather than threading it through
   * component state (nothing here needs a re-render just because the
   * TOKEN rotated). */
  const identityRef = useRef<MintedIdentity | null>(null);
  const deckRef = useRef<{
    registry: ContentRegistry;
    deck: DeckEntry[];
    /** Phase 2c: the definitions `registry` was built from — kept so
     * `OnlineMatch` can re-merge them with `useOnlineMatch`'s own
     * server-derived `definitions` (the OPPONENT's pending cards, or
     * this seat's own if this wallet's `/api/collection` cache happened
     * to be stale) into one combined registry once the match connects. */
    definitions: CardDefinition[];
  } | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Finding 10: consecutive poll-tick failures — reset to 0 on every
   * successful poll, incremented on any failure (a raw non-HTTP error, or
   * a 429), surfaced as an honest error once it crosses the threshold. */
  const consecutivePollFailuresRef = useRef(0);

  const getIdentityToken = useCallback(async (): Promise<string> => {
    const identity = await mintIdentityToken();
    identityRef.current = identity;
    return identity.token;
  }, []);

  /**
   * Offers, in order — a saved built deck (`lib/deckStore.ts`, from
   * `app/deck/page.tsx`) if it's still legal against the wallet's current
   * collection; otherwise a fresh `buildCollectionDeck` sample of the
   * wallet's own collection; otherwise the starter-set default this page
   * always used before. Reads whatever `collectionRef` already has AT
   * THIS MOMENT rather than awaiting `useCollection`'s fetch — this mount
   * effect joins the room immediately; a collection that hasn't finished
   * loading yet simply falls back to the starter deck, same as a wallet
   * with no collection at all.
   *
   * Phase 2c: a saved built deck (`getBuiltDeck()`) is still submitted as
   * bare id strings — `lib/deckStore.ts` doesn't (yet) persist a pending
   * card's token reference alongside its id, so a saved deck containing a
   * pending card will fail the ONLINE join (the server can't verify a
   * claim with no reference attached) even though `ONLINE_FORMAT.
   * allowPending` is `true`. A freshly-sampled `buildCollectionDeck` call
   * (the fallback right below, and the common case for a wallet with no
   * saved deck yet) DOES attach the reference for every pending slot —
   * see that function's own `BuildCollectionDeckResult.deck` doc comment.
   */
  function chooseOnlineDeck(): {
    registry: ContentRegistry;
    deck: DeckEntry[];
    definitions: CardDefinition[];
  } {
    const current = collectionRef.current;
    // Regardless of which deck this SEAT submits, the local `GameBoard`
    // also has to render whatever the OPPONENT plays — a different
    // wallet's own collection, possibly from a different published
    // collection entirely. `fullCatalogRegistry` (the full published
    // catalog plus this wallet's own possibly-pending extras) resolves
    // any real card either seat could hold; a truly deck-illegal id never
    // reaches either seat's board regardless (the match server rejects it
    // at join, per `Lobby.ts`'s own `ONLINE_FORMAT` check). The OPPONENT's
    // own pending cards aren't in `current.definitions` at all — those
    // arrive later via `useOnlineMatch`'s `definitions` (server-derived,
    // from `welcome`/`resync`) and get merged in by `OnlineMatch` below.
    const registry = fullCatalogRegistry(current.definitions);
    const definitions = current.definitions;
    if (current.instances.length > 0) {
      const built = getBuiltDeck();
      if (built) {
        const validation = validateDeckAgainstFormat(
          built.definitionIds,
          current.registry,
          ONLINE_FORMAT,
        );
        if (validation.ok) {
          return { registry, deck: built.definitionIds, definitions };
        }
      }
      const sampled = buildCollectionDeck(
        { instances: current.instances, definitions: current.definitions },
        randomSeed(),
        { format: ONLINE_FORMAT },
      );
      if (sampled.info.validation.ok) {
        return { registry, deck: sampled.deck, definitions };
      }
    }
    return {
      registry,
      deck: getStarterDeck(randomSeed()).deck,
      definitions,
    };
  }

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  /**
   * Finding 11: the single place that transitions into `{kind: "match"}`
   * — both the polling path (`applyLobby` below) and `handleReady`'s own
   * "started" response go through here, so a reload can never present an
   * already-consumed ticket twice. `ticket`'s `jti` (read WITHOUT
   * verifying its signature — see `extractTicketJti`'s doc comment) is
   * compared against the last one THIS browser recorded consuming for
   * this exact `matchId` (`sessionStorage`, so it clears itself once the
   * tab closes): a match is connected identity-only (no `ticket` at all,
   * exactly like a reconnect — see `gameClient.ts`'s optional `ticket`),
   * never re-presenting a ticket `MatchRoom` would reject as already-used.
   * `sessionStorage` access is wrapped defensively — a private-browsing
   * mode or a disabled storage API degrades to "no memory of a prior
   * connection" (falls back to presenting the ticket, the exact
   * pre-finding-11 behavior) rather than crashing the page.
   */
  const enterMatch = useCallback(
    (matchId: string, ticket: string, identityToken: string) => {
      const jti = extractTicketJti(ticket);
      const storageKey = consumedTicketStorageKey(matchId);
      let alreadyConsumed = false;
      try {
        alreadyConsumed =
          jti !== null && sessionStorage.getItem(storageKey) === jti;
      } catch {
        // sessionStorage unavailable — fall back to presenting the ticket.
      }

      if (alreadyConsumed) {
        setState({ kind: "match", matchId, identityToken });
        return;
      }
      if (jti !== null) {
        try {
          sessionStorage.setItem(storageKey, jti);
        } catch {
          // Unavailable — this connection still proceeds normally with
          // the ticket; only the "remember it for a future reload"
          // affordance is lost.
        }
      }
      setState({ kind: "match", matchId, ticket, identityToken });
    },
    [],
  );

  const applyLobby = useCallback(
    (lobby: LobbyStateResponse) => {
      // Finding 14: `decideLobbyUpdate` (`lib/onlineLobby.ts`) is the one
      // place that decides "connect" vs "still waiting" vs "no identity
      // available" — see its own doc comment for why the latter is
      // handled as an honest error rather than a silent no-op.
      const decision = decideLobbyUpdate(
        lobby,
        identityRef.current?.token != null,
      );
      if (decision.kind === "connect") {
        stopPolling();
        enterMatch(
          decision.matchId,
          decision.ticket,
          identityRef.current!.token,
        );
        return;
      }
      if (decision.kind === "error") {
        stopPolling();
        setState({ kind: "error", message: decision.message });
        return;
      }
      setState({ kind: "lobby", lobby });
    },
    [stopPolling, enterMatch],
  );

  useEffect(() => {
    if (!roomCode) {
      setState({ kind: "error", message: "No room code given." });
      return;
    }

    // Finding 3: NO "started once" ref guard here. Under React
    // StrictMode's dev-only double-invoke (mount -> cleanup -> mount
    // again), a guard that latches `true` and never resets makes the
    // SECOND invocation return immediately without calling `start()`
    // again, while the FIRST invocation's own `start()` continuation
    // checks a `cancelled` flag that its OWN (first) cleanup already
    // flipped — so NEITHER invocation ever reaches `applyLobby()`, and
    // the page deadlocks on "Joining room..." forever. Removing the guard
    // lets the second invocation's `start()` run for real: the first
    // invocation's own in-flight network calls still complete, but its
    // OWN `cancelled` check (still scoped to ITS closure) makes it a
    // harmless no-op once they do. `joinLobby` is idempotent server-side
    // (`Lobby.ts`'s "idempotent re-join" — a repeat join just refreshes
    // this seat's deck selection) — a StrictMode-only, dev-only wasted
    // round trip is the only cost, and none of this runs twice in a real
    // production build (StrictMode's double-invoke is dev-only).
    let cancelled = false;

    async function start() {
      try {
        const token = await getIdentityToken();
        const seeded = chooseOnlineDeck();
        deckRef.current = seeded;
        const lobby = await joinLobby(token, roomCode, seeded.deck);
        if (cancelled) return;
        applyLobby(lobby);

        pollTimerRef.current = setInterval(async () => {
          const current = identityRef.current;
          if (!current) return;
          try {
            const polled = await getLobby(current.token, roomCode);
            consecutivePollFailuresRef.current = 0;
            if (!cancelled) applyLobby(polled);
          } catch (err) {
            if (cancelled) return;
            // A genuinely terminal failure (410 expired, 404 gone, etc.)
            // is surfaced immediately — no need to wait for a streak.
            if (err instanceof LobbyApiError && err.status !== 429) {
              stopPolling();
              setState({ kind: "error", message: describeLobbyFailure(err) });
              return;
            }
            // Finding 10: a 429 (previously silently retried forever) or
            // any NON-HTTP failure (a raw network error/timeout — no
            // `LobbyApiError` at all, previously swallowed with NO
            // feedback whatsoever) still gets a few attempts to recover
            // on its own, but not indefinitely.
            consecutivePollFailuresRef.current += 1;
            if (
              consecutivePollFailuresRef.current >=
              MAX_CONSECUTIVE_POLL_FAILURES
            ) {
              stopPolling();
              setState({
                kind: "error",
                message:
                  "Lost the connection to the match server. Reload and try again.",
              });
            }
          }
        }, POLL_INTERVAL_MS);

        refreshTimerRef.current = setInterval(() => {
          void getIdentityToken();
        }, IDENTITY_REFRESH_MS);
      } catch (err) {
        if (cancelled) return;
        setState({ kind: "error", message: describeLobbyFailure(err) });
      }
    }
    void start();

    return () => {
      cancelled = true;
      stopPolling();
      if (refreshTimerRef.current) {
        clearInterval(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
    };
    // Mount-once for this room code, same reasoning as `useLocalMatch.ts`/
    // `useOnlineMatch.ts`'s own mount-only effects: a caller who wants a
    // different room navigates here with a new `?room=`, remounting this
    // whole page (Next.js gives a fresh component instance per route
    // change), rather than this effect reacting to `roomCode` changing in
    // place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleReady() {
    const identity = identityRef.current;
    if (!identity) return;
    setReadying(true);
    try {
      const response = await readyLobby(identity.token, roomCode);
      if (readyResponseStarted(response)) {
        stopPolling();
        enterMatch(response.matchId, response.ticket, identity.token);
        return;
      }
      const lobby = await getLobby(identity.token, roomCode);
      applyLobby(lobby);
    } catch (err) {
      setState({ kind: "error", message: describeLobbyFailure(err) });
    } finally {
      setReadying(false);
    }
  }

  const handleLeave = useCallback(() => {
    stopPolling();
    router.push("/");
  }, [router, stopPolling]);

  if (state.kind === "match") {
    const baseDefinitions = deckRef.current?.definitions;
    if (!baseDefinitions) {
      // Structurally unreachable — `deckRef.current` is set in the same
      // `start()` call that eventually produces a "match" state — but
      // typed defensively rather than a non-null assertion.
      return <LoadingScreen label="Loading game..." />;
    }
    return (
      <OnlineMatch
        matchId={state.matchId}
        ticket={state.ticket}
        identityToken={state.identityToken}
        baseDefinitions={baseDefinitions}
        getIdentityToken={getIdentityToken}
        onExit={handleLeave}
      />
    );
  }

  if (state.kind === "loading") {
    return <LoadingScreen label="Joining room..." />;
  }

  if (state.kind === "error") {
    return (
      <main className="min-h-screen w-full bg-gradient-to-b from-slate-950 via-red-950/20 to-slate-950 flex flex-col items-center justify-center gap-6 p-8">
        <p
          className="text-red-300 text-lg text-center"
          data-testid="lobby-error"
        >
          {state.message}
        </p>
        <button
          data-testid="leave-lobby-button"
          onClick={handleLeave}
          className="px-6 py-3 rounded-xl font-bold uppercase tracking-wider border-2 shadow-xl bg-gradient-to-b from-stone-600 to-stone-800 border-stone-500 text-stone-200 hover:scale-105 active:scale-95"
        >
          Back to lobby list
        </button>
      </main>
    );
  }

  // state.kind === "lobby"
  const { lobby } = state;
  const phase = classifyLobbyPhase(lobby);
  const me = mySeat(lobby);
  const shareUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/play/online?room=${roomCode}`
      : `/play/online?room=${roomCode}`;

  return (
    <main
      className="min-h-screen w-full bg-gradient-to-b from-slate-950 via-emerald-950/40 to-slate-950 flex flex-col items-center justify-center gap-6 p-8"
      data-testid="online-lobby"
    >
      <div className="text-center">
        <h1 className="text-3xl font-bold text-amber-200 mb-1">
          Room <span data-testid="room-code-display">{roomCode}</span>
        </h1>
        <p className="text-amber-100/60 text-sm">
          Share the link to invite an opponent.
        </p>
        <p
          className="text-amber-100/40 text-xs mt-2 max-w-sm mx-auto"
          data-testid="dev-identity-note"
        >
          Dev mode: this seat is a guest session, unrelated to any wallet you
          connected. Your deck below uses your wallet&apos;s collection when one
          is loaded, but does not authenticate as it.
        </p>
      </div>

      <div className="flex items-center gap-2 w-full max-w-md">
        <input
          readOnly
          data-testid="share-link-input"
          value={shareUrl}
          onFocus={(e) => e.currentTarget.select()}
          className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-stone-900 border-2 border-stone-600 text-stone-200 text-sm"
        />
        <button
          data-testid="copy-share-link-button"
          onClick={() => {
            void navigator.clipboard?.writeText(shareUrl);
          }}
          className="px-4 py-2 rounded-lg font-bold text-sm uppercase tracking-wider border-2 shadow-xl bg-gradient-to-b from-stone-600 to-stone-800 border-stone-500 text-stone-200 hover:scale-105 active:scale-95"
        >
          Copy
        </button>
      </div>

      <div className="flex gap-4" data-testid="lobby-seats">
        {lobby.seats.map((seat) => (
          <div
            key={seat.seat}
            data-testid="lobby-seat"
            data-seat={seat.seat}
            data-you={seat.you}
            data-ready={seat.ready}
            className={cn(
              "px-4 py-3 rounded-xl border-2 text-center min-w-[120px]",
              seat.ready
                ? "border-green-500 bg-green-950/40 text-green-200"
                : "border-stone-600 bg-stone-900/60 text-stone-300",
            )}
          >
            <div className="font-bold uppercase tracking-wide text-xs">
              {seat.seat}
              {seat.you ? " (you)" : ""}
            </div>
            <div className="text-sm mt-1">
              {seat.ready ? "Ready" : "Not ready"}
            </div>
          </div>
        ))}
        {lobby.seats.length < 2 && (
          <div
            data-testid="lobby-seat-empty"
            className="px-4 py-3 rounded-xl border-2 border-dashed border-stone-700 text-center min-w-[120px] text-stone-500 text-sm"
          >
            Waiting for opponent...
          </div>
        )}
      </div>

      <button
        data-testid="ready-button"
        onClick={handleReady}
        disabled={
          readying || Boolean(me?.ready) || phase === "waiting-for-opponent"
        }
        className={cn(
          "px-8 py-3 rounded-xl font-bold text-lg uppercase tracking-wider border-2 shadow-xl transition-all",
          readying || me?.ready || phase === "waiting-for-opponent"
            ? "bg-stone-700 border-stone-600 text-stone-400 cursor-not-allowed"
            : "bg-gradient-to-b from-green-500 to-green-700 border-green-400 text-white hover:scale-105 active:scale-95",
        )}
      >
        {me?.ready ? "Waiting for opponent..." : "Ready"}
      </button>

      <button
        data-testid="leave-lobby-button"
        onClick={handleLeave}
        className="text-amber-200/60 text-sm underline hover:text-amber-200"
      >
        Leave
      </button>
    </main>
  );
}

function OnlineMatch({
  matchId,
  ticket,
  identityToken,
  baseDefinitions,
  getIdentityToken,
  onExit,
}: {
  matchId: string;
  ticket?: string;
  identityToken: string;
  /** This seat's own wallet-resolved definitions (`chooseOnlineDeck`'s
   * `fullCatalogRegistry` input) — merged below with `session.
   * definitions` (server-derived, from `welcome`/`resync`) into the ONE
   * registry `GameBoard` renders from, so a pending card is correctly
   * resolvable whether this wallet already knew about it or only learned
   * of it (the OPPONENT's own pending card) once the match connected. */
  baseDefinitions: CardDefinition[];
  getIdentityToken: () => Promise<string>;
  onExit: () => void;
}) {
  const session = useOnlineMatch({
    matchId,
    identityToken,
    ticket,
    getIdentityToken,
  });

  // Phase 2c: recomputed whenever the server delivers a new derived
  // definition (rare — at most once per match, on the first welcome/
  // resync that carries any) — `session.definitions` starts `{}` and
  // only grows, so this never drops a definition already merged in.
  const registry = useMemo(
    () =>
      createRegistry([
        ...baseDefinitions,
        ...Object.values(session.definitions ?? {}),
      ]),
    [baseDefinitions, session.definitions],
  );

  return (
    <main className="h-screen w-screen overflow-hidden">
      <GameBoard session={session} registry={registry} onExit={onExit} />
    </main>
  );
}

export default function OnlinePlayPage() {
  return (
    <Suspense fallback={<LoadingScreen label="Loading..." />}>
      <OnlineMatchContent />
    </Suspense>
  );
}
