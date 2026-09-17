import { env, exports } from "cloudflare:workers";
import { STARTER_SET } from "@gom/content";
import type { CreateLobbyResponse, LobbyStateResponse } from "@gom/protocol";
import type { Env } from "../src/env";

/** The real Worker bindings, as configured by `wrangler.toml` and run by
 * `@cloudflare/vitest-pool-workers`'s Miniflare instance — not a mock. */
export const testEnv = env as unknown as Env;

/** Calls this Worker's own `fetch` handler via the runtime's loopback
 * export binding (`exports.default`, from `import { exports } from
 * "cloudflare:workers"`) — the modern replacement for the deprecated
 * `SELF.fetch()` pattern. Exercises the real router in `src/index.ts`
 * exactly as an external HTTP client would, including a real WebSocket
 * upgrade (the returned `Response.webSocket` is a live client-side
 * WebSocket end for tests to `.accept()`/`.send()`/listen on). */
export async function callWorker(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  return exports.default.fetch(new Request(`http://test${path}`, init));
}

export async function jsonBody<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/**
 * A per-socket FIFO of every message it has ever received, drained by
 * `nextMessage()`. This exists because `MatchRoom` can — and routinely
 * does — push a message to a seat's socket at a moment the test hasn't
 * yet called `nextMessage()` for it (e.g. it's still `await`ing a
 * DIFFERENT socket's ack from the very same broadcast). A plain
 * `addEventListener("message", ...)` attached only inside `nextMessage()`
 * would miss any message that arrives before that call runs — standard
 * `EventTarget` dispatch never replays a past event to a listener added
 * after the fact. `ensureQueue()` attaches ONE persistent listener the
 * moment a socket is created (see `openMatchSocket` below), so nothing
 * dispatched before a `nextMessage()` call is ever lost: it just sits in
 * `queue` until drained.
 */
interface SocketQueueState {
  queue: unknown[];
  waiters: Array<{
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>;
  closed: { code: number; reason: string } | null;
}

const socketQueues = new WeakMap<WebSocket, SocketQueueState>();

function ensureQueue(ws: WebSocket): SocketQueueState {
  const existing = socketQueues.get(ws);
  if (existing) return existing;

  const state: SocketQueueState = { queue: [], waiters: [], closed: null };
  socketQueues.set(ws, state);

  ws.addEventListener("message", (event: MessageEvent) => {
    const raw =
      typeof event.data === "string"
        ? event.data
        : new TextDecoder().decode(event.data as ArrayBuffer);
    const parsed = JSON.parse(raw);
    const waiter = state.waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(parsed);
    } else {
      state.queue.push(parsed);
    }
  });

  const failAllWaiters = (error: Error) => {
    while (state.waiters.length > 0) {
      const waiter = state.waiters.shift()!;
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  };
  ws.addEventListener("close", (event: CloseEvent) => {
    state.closed = { code: event.code, reason: event.reason };
    failAllWaiters(new Error(`socket closed (${event.code} ${event.reason})`));
  });
  ws.addEventListener("error", () => {
    failAllWaiters(new Error("socket error"));
  });

  return state;
}

/** Returns the next message `ws` has received (from its queue if one is
 * already buffered, otherwise waits up to `timeoutMs`). Rejects if the
 * queue is empty AND the socket has already closed/errored, or if
 * nothing arrives before the timeout. */
export function nextMessage<T = unknown>(
  ws: WebSocket,
  timeoutMs = 2_000,
): Promise<T> {
  const state = ensureQueue(ws);

  if (state.queue.length > 0) {
    return Promise.resolve(state.queue.shift() as T);
  }
  if (state.closed) {
    return Promise.reject(
      new Error(
        `nextMessage: socket already closed (${state.closed.code} ${state.closed.reason})`,
      ),
    );
  }

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const idx = state.waiters.findIndex((w) => w.resolve === resolveUnknown);
      if (idx >= 0) state.waiters.splice(idx, 1);
      reject(new Error(`nextMessage: timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const resolveUnknown = (value: unknown) => resolve(value as T);
    state.waiters.push({ resolve: resolveUnknown, reject, timer });
  });
}

export interface OpenSocketResult {
  response: Response;
  ws: WebSocket;
}

/**
 * Opens (and `.accept()`s) a match WebSocket for one seat, exactly the way
 * a browser client would per `packages/protocol`'s `formatWsSubprotocol`
 * contract: `Sec-WebSocket-Protocol: gom.v<N>, <kind>.<token>`, `?
 * playerId=` on the URL. Throws if the upgrade didn't succeed (status
 * !== 101 or no `webSocket` on the response) so a test's assertions never
 * have to distinguish "upgrade failed" from "later assertion failed".
 */
export async function openMatchSocket(options: {
  matchId: string;
  playerId: string;
  kind: "ticket" | "reconnect";
  token: string;
  origin?: string;
  protocolVersion?: number;
}): Promise<OpenSocketResult> {
  const {
    matchId,
    playerId,
    kind,
    token,
    origin,
    protocolVersion = 1,
  } = options;
  const headers = new Headers({
    Upgrade: "websocket",
    "Sec-WebSocket-Protocol": `gom.v${protocolVersion}, ${kind}.${token}`,
  });
  if (origin) headers.set("Origin", origin);

  const response = await callWorker(
    `/match/${matchId}/ws?playerId=${encodeURIComponent(playerId)}`,
    { headers },
  );
  const ws = response.webSocket;
  if (response.status !== 101 || !ws) {
    const body = await response.text().catch(() => "<no body>");
    throw new Error(
      `openMatchSocket: expected a 101 upgrade, got ${response.status}: ${body}`,
    );
  }
  ws.accept();
  // Attach the persistent message queue IMMEDIATELY — see `ensureQueue`'s
  // doc comment. Anything `MatchRoom` pushes to this seat from this point
  // on (including the `welcome` this same call already triggered
  // server-side) is captured, however many `nextMessage()` calls away the
  // caller's first read of it might be.
  ensureQueue(ws);
  return { response, ws };
}

/** A legal 30-card deck built entirely from the free starter set,
 * respecting `validateDeck`'s copy caps (2 for Common/Rare/Epic, 1 for
 * Legendary/Mythic) — what every test in this suite hands the lobby as
 * both seats' deck, mirroring what `apps/web`'s stage-3 deck builder
 * would submit without depending on any UI code. */
export function buildStarterDeck(): string[] {
  const deck: string[] = [];
  for (const def of STARTER_SET) {
    const copies =
      def.rarity === "Legendary" || def.rarity === "Mythic" ? 1 : 2;
    for (let i = 0; i < copies && deck.length < 30; i++) deck.push(def.id);
    if (deck.length >= 30) break;
  }
  return deck.slice(0, 30);
}

export interface ReadyMatch {
  roomCode: string;
  matchId: string;
  ticketP1: string;
  ticketP2: string;
}

/** Runs the full lobby happy path (create -> join p1 -> join p2 -> ready
 * p1 -> ready p2) and returns both seats' tickets — the shared setup every
 * WebSocket-level test in this suite needs before it can open a match
 * connection. */
export async function setUpReadyMatch(
  playerIds: [string, string] = ["p1", "p2"],
): Promise<ReadyMatch> {
  const [p1, p2] = playerIds;
  const deck = buildStarterDeck();

  const createRes = await callWorker("/lobby", { method: "POST" });
  const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);

  await callWorker(`/lobby/${roomCode}/join`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ playerId: p1, deck }),
  });
  await callWorker(`/lobby/${roomCode}/join`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ playerId: p2, deck }),
  });

  const readyP1Res = await callWorker(`/lobby/${roomCode}/ready`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ playerId: p1 }),
  });
  // p1's own `ready` call never carries a ticket (p2 hasn't readied yet at
  // this point) — its body is uninteresting here; p1 gets its ticket from
  // the `pollP1` request below instead.
  await jsonBody<LobbyStateResponse>(readyP1Res);

  const readyP2Res = await callWorker(`/lobby/${roomCode}/ready`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ playerId: p2 }),
  });
  const readyP2 = await jsonBody<LobbyStateResponse>(readyP2Res);

  const pollP1Res = await callWorker(`/lobby/${roomCode}?playerId=${p1}`);
  const pollP1 = await jsonBody<LobbyStateResponse>(pollP1Res);

  if (!readyP2.matchId || !readyP2.ticket || !pollP1.ticket) {
    throw new Error("setUpReadyMatch: match did not start as expected");
  }

  return {
    roomCode,
    matchId: readyP2.matchId,
    ticketP1: pollP1.ticket,
    ticketP2: readyP2.ticket,
  };
}
