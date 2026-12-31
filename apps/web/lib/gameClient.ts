/**
 * WebSocket client for one seat of one authoritative match on `@gom/match`
 * (see `apps/match/README.md`'s "Wire API"). Owns the connection
 * lifecycle, `Sec-WebSocket-Protocol` handshake, `clientSeq` bookkeeping,
 * and reconnect/backoff policy — nothing here ever decides a game outcome
 * (per this stage's hard rule): every `PlayerView`/`MatchEvent` this
 * module hands to its callbacks is exactly what the server sent,
 * `ServerMessageSchema.parse()`-validated, never locally derived.
 *
 * Deliberately three SEPARATE callbacks (`onView`/`onEvents`/`onStatus`)
 * rather than one combined "step" callback: `welcome`/`resync` carry a
 * full `PlayerView` but no events; `events` carries projected
 * `MatchEvent[]` but no view (see `@gom/protocol`'s `serverMessage.ts` —
 * the server never sends both together, to keep the chatty `events`
 * message small). Pairing an `events` batch with the fresh view it
 * produced (so it can be pushed into `apps/web/lib/animationQueue.ts`
 * exactly like local play) is `useOnlineMatch.ts`'s job, via an explicit
 * `resync()` round trip after each batch — see that file's doc comment.
 * This file has no opinion on animation at all.
 */
import {
  PROTOCOL_VERSION,
  ServerMessageSchema,
  formatWsSubprotocol,
  type RejectedCode,
  type ServerMessage,
} from "@gom/protocol";
import type {
  CardDefinition,
  Command,
  MatchEvent,
  PlayerView,
} from "@gom/engine";

export type GameClientStatus =
  | "idle"
  | "connecting"
  | "open"
  | "reconnecting"
  | "evicted"
  | "ended"
  | "closed";

export interface ViewMeta {
  serverSeq: number;
  /** See `@gom/protocol`'s `serverMessage.ts` doc comment — `null` when no
   * turn/mulligan timer is currently running (e.g. `gameOver`). */
  deadlineAt: number | null;
  /** Phase 2c: server-DERIVED `CardDefinition`s for any PENDING card
   * either seat's deck referenced (`@gom/protocol`'s `serverMessage.ts`
   * doc comment) — `undefined` when this match has none (the common
   * case). `useOnlineMatch.ts` merges this into the registry it hands
   * `GameBoard`, so a pending card renders its real name/art/stats even
   * when this wallet never resolved it itself via `/api/collection`. */
  definitions?: Record<string, CardDefinition>;
}

export interface EventsMeta {
  serverSeq: number;
  /** Present only on the broadcast that acks THIS client's own submitted
   * command (see `@gom/protocol`'s `EventsMessageSchema` doc comment). */
  ackClientSeq?: number;
  deadlineAt: number | null;
}

export interface RejectionInfo {
  code: RejectedCode;
  reason: string;
  /** Absent for the handful of transport-level codes that can fire before
   * a `ClientMessage` was ever parsed (`FRAME_TOO_LARGE`, `MALFORMED_
   * MESSAGE`, `PROTOCOL_VERSION_MISMATCH`) — see `RejectedMessageSchema`'s
   * doc comment in `@gom/protocol`. */
  clientSeq?: number;
}

export interface GameClientOptions {
  /** The Worker's WS base URL, e.g. `matchServerConfig.getMatchServerWsUrl()`
   * (`ws://localhost:8787` for local dev). */
  wsUrl: string;
  matchId: string;
  /** The identity token to open the FIRST connection with. Every
   * subsequent reconnect calls `getIdentityToken()` instead (a token
   * minted for the first connect may have expired by the time a
   * reconnect happens — see `apps/match/README.md`'s TTL contract). */
  identityToken: string;
  /** The single-use match ticket for the FIRST connection only — never
   * reused on a reconnect (see `@gom/protocol`'s `formatWsSubprotocol`
   * doc comment: a reconnect carries no ticket segment at all).
   * Optional (finding 11): a caller that already knows its ticket has
   * been consumed once before (e.g. a page reload after this browser
   * already opened one connection for this match — see `app/play/online/
   * page.tsx`'s `CONSUMED_TICKET_STORAGE_KEY` handling) connects
   * identity-only from the start, exactly like a reconnect, rather than
   * presenting a ticket `MatchRoom` will reject as already-used. */
  ticket?: string;
  /** Called before every reconnect attempt (never for the first connect,
   * which already has `identityToken` above) to get a fresh, non-expired
   * token. */
  getIdentityToken: () => Promise<string>;
  onView?: (view: PlayerView, meta: ViewMeta) => void;
  onEvents?: (events: MatchEvent[], meta: EventsMeta) => void;
  /** `reason` is present only for a `"closed"` transition this client
   * itself gave up on (finding 7's reconnect-attempt cap) — every other
   * status transition calls this with one argument, exactly as before. */
  onStatus?: (status: GameClientStatus, reason?: string) => void;
  onRejected?: (rejection: RejectionInfo) => void;
  /** Injectable for tests — defaults to the global `WebSocket`. */
  WebSocketImpl?: typeof WebSocket;
  backoff?: {
    /** First retry delay, ms. */
    baseMs: number;
    /** Ceiling any retry delay is clamped to, ms. */
    maxMs: number;
    /** Multiplier applied to the delay after each failed attempt. */
    factor: number;
  };
}

export type SubmitOutcome = { ok: true } | { ok: false; reason: string };

export interface GameClient {
  connect(): void;
  /** Closes the socket (if open) and stops any pending reconnect —
   * terminal: a disposed client is never reused, callers create a fresh
   * one to reconnect after this. */
  disconnect(): void;
  /** Sends a `ClientMessage` for `command` at the next expected
   * `clientSeq`. Synchronous result reflects only "was this actually sent
   * over an open socket" — the real accept/reject verdict arrives later
   * via `onEvents`/`onRejected`, exactly like a real network call must
   * work (there is no way to know the server's answer synchronously). */
  submit(command: Command): SubmitOutcome;
  /** Requests a full `resync` (answered via `onView`). */
  resync(): void;
  readonly status: GameClientStatus;
}

const DEFAULT_BACKOFF = { baseMs: 500, maxMs: 10_000, factor: 2 } as const;

/** Finding 7: an unbounded reconnect loop never gave up — a permanently
 * dead server/network left this client retrying forever with no way for
 * a consumer to tell "still trying" from "will never succeed again".
 * After this many CONSECUTIVE failed attempts (reset to 0 by any
 * successful `welcome` — see the `"welcome"` case below), this client
 * stops entirely and transitions to `"closed"` with a reason, exactly
 * like a deliberate `disconnect()` — a disposed client is never reused
 * either way, so a consumer's only remaining move is to mint a fresh one. */
const MAX_RECONNECT_ATTEMPTS = 8;

/** Finding 7: a 429 from `getIdentityToken()` (the identity-minting
 * route's own rate limiter — see `lib/identity/rateLimit.ts`) means
 * hammering it again on the very next exponential-backoff tick would
 * just get rate-limited again; wait substantially longer instead of
 * compounding the normal backoff ramp. */
const RATE_LIMIT_BACKOFF_MS = 15_000;

/** Duck-typed rather than an `instanceof` check against a specific error
 * class: `getIdentityToken` is caller-supplied (`apps/web/lib/
 * identityClient.ts`'s `IdentityMintError` in production, a plain
 * rejection in tests), and every implementation this client has ever
 * seen rejects with a `.status` numeric property for an HTTP failure. */
function isRateLimitedError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    (err as { status: unknown }).status === 429
  );
}

/** WebSocket close code `MatchRoom` uses when a newer connection for the
 * same seat evicts an older one (see `apps/match/src/durable/MatchRoom.ts`)
 * — never worth reconnecting from: the OTHER connection is now the live
 * one, and reconnecting here would just evict it right back. */
const EVICTED_CLOSE_CODE = 4001;

function buildProtocols(identityToken: string, ticketToken?: string): string[] {
  // `formatWsSubprotocol` returns the wire's comma-joined header VALUE
  // (`"gom.v1, identity.<token>[, ticket.<token>]"`) — useful as-is for
  // documentation and for a raw HTTP-level test harness, but NOT a legal
  // single argument to a real `WebSocket` constructor: the WHATWG spec
  // forbids a comma inside any one protocol token, so passing this whole
  // joined string as ONE array element throws a `SyntaxError` in a real
  // browser. Splitting it back into individual tokens gives the browser
  // an array it re-joins with ", " itself when it sends the actual
  // handshake header — byte-identical to `formatWsSubprotocol`'s output,
  // constructed the way the WebSocket API actually requires.
  return formatWsSubprotocol(identityToken, ticketToken).split(", ");
}

export function createGameClient(options: GameClientOptions): GameClient {
  const backoff = options.backoff ?? DEFAULT_BACKOFF;
  const WS = options.WebSocketImpl ?? WebSocket;

  let socket: WebSocket | null = null;
  let status: GameClientStatus = "idle";
  let disposed = false;
  let hasEverConnected = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let highestSeenServerSeq = -1;
  let nextClientSeq = 0;
  let matchEnded = false;

  function setStatus(next: GameClientStatus, reason?: string): void {
    if (status === next) return;
    status = next;
    if (reason !== undefined) options.onStatus?.(next, reason);
    else options.onStatus?.(next);
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  /** `delayOverrideMs`: finding 7's rate-limit case bypasses the normal
   * exponential ramp with a longer fixed cooldown instead of compounding
   * the two. */
  function scheduleReconnect(delayOverrideMs?: number): void {
    if (disposed || matchEnded) return;
    if (reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
      // Finding 7: give up for good rather than retrying forever — see
      // `MAX_RECONNECT_ATTEMPTS`'s doc comment. Terminal, exactly like an
      // explicit `disconnect()`: this client is never reused after this.
      clearReconnectTimer();
      setStatus("closed", "gave up reconnecting after repeated failures");
      return;
    }
    clearReconnectTimer();
    const delay =
      delayOverrideMs ??
      Math.min(
        backoff.maxMs,
        backoff.baseMs * backoff.factor ** reconnectAttempt,
      );
    reconnectAttempt += 1;
    setStatus("reconnecting");
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void reconnectNow();
    }, delay);
  }

  async function reconnectNow(): Promise<void> {
    if (disposed || matchEnded) return;
    let token: string;
    try {
      token = await options.getIdentityToken();
    } catch (err) {
      // Couldn't mint a fresh token (e.g. the identity route is down, or
      // rate-limited) — back off again rather than crash the client.
      // Finding 7: a 429 specifically gets a much longer, fixed cooldown
      // instead of re-minting again on the very next exponential tick.
      scheduleReconnect(
        isRateLimitedError(err) ? RATE_LIMIT_BACKOFF_MS : undefined,
      );
      return;
    }
    if (disposed || matchEnded) return;
    openSocket(token, undefined);
  }

  function openSocket(
    identityToken: string,
    ticketToken: string | undefined,
  ): void {
    setStatus(hasEverConnected ? "reconnecting" : "connecting");
    const protocols = buildProtocols(identityToken, ticketToken);
    const url = `${options.wsUrl}/match/${options.matchId}/ws`;
    const ws = new WS(url, protocols);
    socket = ws;

    ws.addEventListener("open", () => {
      // Real handshake success is confirmed by the server's `welcome`
      // message, not this event — `status` flips to "open" there.
    });
    ws.addEventListener("message", (event: MessageEvent) => {
      handleMessage(event.data);
    });
    ws.addEventListener("close", (event: CloseEvent) => {
      if (socket !== ws) return; // a stale socket's close, already replaced
      socket = null;
      handleClose(event.code);
    });
    ws.addEventListener("error", () => {
      // A `close` event always follows an `error` on a real WebSocket;
      // all handling lives in the `close` handler above to avoid acting
      // twice on the same disconnect.
    });
  }

  function handleClose(code: number): void {
    if (disposed) return;
    if (code === EVICTED_CLOSE_CODE) {
      setStatus("evicted");
      return;
    }
    if (matchEnded) {
      setStatus("ended");
      return;
    }
    scheduleReconnect();
  }

  function handleMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const result = ServerMessageSchema.safeParse(parsed);
    if (!result.success) return;
    const msg: ServerMessage = result.data;

    switch (msg.type) {
      case "welcome": {
        // Real bug found via e2e (stage 4d): `highestSeenServerSeq` must
        // track ONLY "the highest serverSeq for which this client has
        // actually received the EVENTS content" (via the `"events"` case
        // below) — NEVER merely "the highest serverSeq any message has
        // ever mentioned". A `welcome`'s own `serverSeq` is a VIEW-level
        // fact (the server's current state), not a claim that this client
        // has seen the individual events behind it. The original version
        // of this code advanced `highestSeenServerSeq` to the welcome's
        // own `serverSeq` HERE, before ever sending `since` — so by the
        // time the `since` reply (an `"events"` message) came back
        // reporting that SAME terminal `serverSeq` (nothing new happened
        // in between), the dedup check below (`msg.serverSeq <=
        // highestSeenServerSeq`) treated the ENTIRE backfill as
        // already-seen and dropped it outright — on every single
        // reconnect/fresh-page-load, not just the rare live-broadcast
        // race it was meant to guard against. That silently zeroed out
        // `matchStats` after every reload (caught by `online-match.spec.
        // ts`'s reload test asserting real `cardsPlayed` continuity, not
        // by any mocked-transport unit test, which never has independent
        // "welcome view" vs "events content" to distinguish). Fixed by
        // never touching `highestSeenServerSeq` here (or in `"resync"`
        // below) at all — only the `"events"` case ever advances it.
        const lastSeenBeforeThisWelcome = highestSeenServerSeq;

        hasEverConnected = true;
        reconnectAttempt = 0;
        // Stage 4b1's additive `lastAppliedClientSeq` (see `@gom/protocol`'s
        // `serverMessage.ts`) — absent only for a server predating this
        // field, in which case fresh-connect-at-0 is the correct fallback
        // (a brand new seat's `lastAppliedClientSeq` is always -1 anyway).
        nextClientSeq = (msg.lastAppliedClientSeq ?? -1) + 1;
        setStatus("open");
        options.onView?.(msg.view, {
          serverSeq: msg.serverSeq,
          deadlineAt: msg.deadlineAt ?? null,
          definitions: msg.definitions,
        });
        if (msg.view.phase === "gameOver") matchEnded = true;
        // Finding 6 (+ finding 2's overlap fix): ALWAYS ask for the tail
        // since whatever THIS CLIENT INSTANCE last actually saw — not
        // only on a detected same-instance reconnect (`hasEverConnected`
        // before this welcome). A brand new page load is, from this
        // instance's own point of view, structurally IDENTICAL to a
        // reconnect: `highestSeenServerSeq` starts at `-1` either way, so
        // this naturally becomes a `since -1` full-history backfill for a
        // fresh page loaded into an already-started match — the fix for
        // the known "event-derived stats undercount after reconnect" —
        // while a genuine reconnect asks for exactly its own missed tail.
        // `useOnlineMatch.ts` fast-forwards a resulting large batch
        // instead of animating it (see that file's doc comment) so this
        // never blocks input on a real reconnect the way serial replay
        // used to. The server-side dedup this depends on lives in the
        // `"events"` case below (drops anything already fully seen), so a
        // harmless race with a live broadcast landing before this reply
        // never double-applies.
        send({
          type: "since",
          v: PROTOCOL_VERSION,
          lastSeenSeq: lastSeenBeforeThisWelcome,
        });
        break;
      }
      case "resync": {
        // Same reasoning as `"welcome"` above: a resync's `serverSeq` is a
        // VIEW-level fact, never advanced into `highestSeenServerSeq`
        // (that's exclusively the `"events"` case's job).
        options.onView?.(msg.view, {
          serverSeq: msg.serverSeq,
          deadlineAt: msg.deadlineAt ?? null,
          definitions: msg.definitions,
        });
        if (msg.view.phase === "gameOver") matchEnded = true;
        break;
      }
      case "events": {
        // Finding 2: drop anything already fully covered by what this
        // client has already seen — closes the "live batches between
        // welcome and the since reply are applied twice" overlap (a live
        // broadcast racing ahead of the `since` reply this same welcome
        // triggered above can otherwise deliver the SAME trailing content
        // twice, since `MatchRoom`'s `since` reply always reports the
        // wire's single terminal `serverSeq` for the whole batch, not a
        // starting point). A batch whose reported `serverSeq` is `<=`
        // what's already been seen can contain nothing new by
        // construction (the server never regresses `serverSeq`), so it's
        // always safe to drop outright.
        if (msg.serverSeq <= highestSeenServerSeq) break;
        highestSeenServerSeq = msg.serverSeq;
        options.onEvents?.(msg.events, {
          serverSeq: msg.serverSeq,
          ackClientSeq: msg.ackClientSeq,
          deadlineAt: msg.deadlineAt ?? null,
        });
        if (msg.events.some((e) => e.type === "MatchEnded")) matchEnded = true;
        break;
      }
      case "duplicate": {
        // An exact retry of the last-applied command — the server never
        // re-ran it, but it DID already apply once; resume numbering from
        // here rather than treating this as any kind of error.
        nextClientSeq = msg.clientSeq + 1;
        break;
      }
      case "rejected": {
        // Finding 1: the server never advanced `lastAppliedClientSeq` for
        // a rejected command — only `submit()`'s own optimistic increment
        // (below, at send time) did. Roll `nextClientSeq` back to the
        // rejected value so the NEXT submit resends the same, still-
        // expected seq instead of permanently drifting one ahead of the
        // server (which would make every later command look like
        // `FUTURE_SEQ` until a reconnect's `welcome.lastAppliedClientSeq`
        // happened to resync it). `msg.clientSeq` is absent only for the
        // handful of transport-level codes that fire before a
        // `ClientMessage` was ever parsed (`FRAME_TOO_LARGE`/
        // `MALFORMED_MESSAGE`/`PROTOCOL_VERSION_MISMATCH` — see
        // `RejectedMessageSchema`'s doc comment); there's no clientSeq to
        // roll back to for those, a documented residual (self-heals on
        // the next reconnect's `welcome` regardless).
        if (msg.clientSeq !== undefined) nextClientSeq = msg.clientSeq;
        options.onRejected?.({
          code: msg.code,
          reason: msg.reason,
          clientSeq: msg.clientSeq,
        });
        break;
      }
      case "error": {
        // Reserved for exceptional server-side failures outside the
        // codified `rejected` codes (see `@gom/protocol`'s doc comment) —
        // surfaced through the same callback with a synthetic code so a
        // consumer has exactly one place to look for "something the
        // server didn't like".
        options.onRejected?.({ code: "UNKNOWN_COMMAND", reason: msg.message });
        break;
      }
    }
  }

  function send(payload: unknown): boolean {
    if (!socket || socket.readyState !== WS.OPEN) return false;
    socket.send(JSON.stringify(payload));
    return true;
  }

  return {
    connect(): void {
      if (disposed) return;
      openSocket(options.identityToken, options.ticket);
    },

    disconnect(): void {
      disposed = true;
      clearReconnectTimer();
      setStatus("closed");
      const ws = socket;
      socket = null;
      ws?.close(1000, "client disconnect");
    },

    submit(command: Command): SubmitOutcome {
      const clientSeq = nextClientSeq;
      const sent = send({
        v: PROTOCOL_VERSION,
        clientSeq,
        matchId: options.matchId,
        command,
      });
      if (!sent) return { ok: false, reason: "socket is not open" };
      // Optimistically advance — a `rejected` (STALE_SEQ/FUTURE_SEQ) would
      // mean this guess was wrong, but that can only happen if something
      // OTHER than this client already changed `lastAppliedClientSeq`
      // (impossible for a single-writer seat) or a bug; `duplicate`/
      // `welcome` on the next reconnect are the actual sources of truth
      // and always win over this local counter (see their handlers
      // above).
      nextClientSeq = clientSeq + 1;
      return { ok: true };
    },

    resync(): void {
      send({ type: "resync", v: PROTOCOL_VERSION });
    },

    get status(): GameClientStatus {
      return status;
    },
  };
}
