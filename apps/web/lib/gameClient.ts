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
import type { Command, MatchEvent, PlayerView } from "@gom/engine";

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
   * doc comment: a reconnect carries no ticket segment at all). */
  ticket: string;
  /** Called before every reconnect attempt (never for the first connect,
   * which already has `identityToken` above) to get a fresh, non-expired
   * token. */
  getIdentityToken: () => Promise<string>;
  onView?: (view: PlayerView, meta: ViewMeta) => void;
  onEvents?: (events: MatchEvent[], meta: EventsMeta) => void;
  onStatus?: (status: GameClientStatus) => void;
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

  function setStatus(next: GameClientStatus): void {
    if (status === next) return;
    status = next;
    options.onStatus?.(next);
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect(): void {
    if (disposed || matchEnded) return;
    clearReconnectTimer();
    const delay = Math.min(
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
    } catch {
      // Couldn't mint a fresh token (e.g. the identity route is down) —
      // back off again rather than crash the client.
      scheduleReconnect();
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
        // A RECONNECT (as opposed to this client's very first connect)
        // when a welcome was already received before this one — captured
        // BEFORE `highestSeenServerSeq` below is updated to this welcome's
        // own value, so the `since` request just below asks for the tail
        // starting AFTER whatever this client last actually saw, not
        // after the value the fresh welcome itself just reported.
        const isReconnect = hasEverConnected;
        const lastSeenBeforeThisWelcome = highestSeenServerSeq;

        hasEverConnected = true;
        reconnectAttempt = 0;
        highestSeenServerSeq = Math.max(highestSeenServerSeq, msg.serverSeq);
        // Stage 4b1's additive `lastAppliedClientSeq` (see `@gom/protocol`'s
        // `serverMessage.ts`) — absent only for a server predating this
        // field, in which case fresh-connect-at-0 is the correct fallback
        // (a brand new seat's `lastAppliedClientSeq` is always -1 anyway).
        nextClientSeq = (msg.lastAppliedClientSeq ?? -1) + 1;
        setStatus("open");
        options.onView?.(msg.view, {
          serverSeq: msg.serverSeq,
          deadlineAt: msg.deadlineAt ?? null,
        });
        if (msg.view.phase === "gameOver") matchEnded = true;
        // Per this stage's reconnect policy: after a reconnect's welcome,
        // ask for exactly the missed tail. `welcome`'s own `view` is
        // already the full authoritative state, so this is purely to let
        // `onEvents` (and therefore any animation queue built on it)
        // replay what happened while this client was disconnected,
        // rather than jumping straight to the end state with no events to
        // show for it.
        if (isReconnect) {
          send({
            type: "since",
            v: PROTOCOL_VERSION,
            lastSeenSeq: lastSeenBeforeThisWelcome,
          });
        }
        break;
      }
      case "resync": {
        highestSeenServerSeq = Math.max(highestSeenServerSeq, msg.serverSeq);
        options.onView?.(msg.view, {
          serverSeq: msg.serverSeq,
          deadlineAt: msg.deadlineAt ?? null,
        });
        if (msg.view.phase === "gameOver") matchEnded = true;
        break;
      }
      case "events": {
        highestSeenServerSeq = Math.max(highestSeenServerSeq, msg.serverSeq);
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
