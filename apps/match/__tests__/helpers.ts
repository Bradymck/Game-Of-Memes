import { runDurableObjectAlarm } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { STARTER_SET } from "@gom/content";
import {
  formatWsSubprotocol,
  mintIdentity,
  type CreateLobbyResponse,
  type LobbyStateResponse,
  type ServerMessage,
} from "@gom/protocol";
import type { Env } from "../src/env";

type EventsMsg = Extract<ServerMessage, { type: "events" }>;
type WelcomeMsg = Extract<ServerMessage, { type: "welcome" }>;

/** The real Worker bindings, as configured by `wrangler.toml` and run by
 * `@cloudflare/vitest-pool-workers`'s Miniflare instance — not a mock. */
export const testEnv = env as unknown as Env;

/** Matches `vitest.config.ts`'s `TEST_BINDINGS.ALLOWED_ORIGINS` — the one
 * Origin every test in this suite is implicitly "browsing from" unless it
 * explicitly asks for something else (finding 11's own tests do). */
export const DEFAULT_TEST_ORIGIN = "http://localhost:3000";

/**
 * Calls this Worker's own `fetch` handler via the runtime's loopback
 * export binding (`exports.default`, from `import { exports } from
 * "cloudflare:workers"`) — the modern replacement for the deprecated
 * `SELF.fetch()` pattern. Exercises the real router in `src/index.ts`
 * exactly as an external HTTP client would, including a real WebSocket
 * upgrade (the returned `Response.webSocket` is a live client-side
 * WebSocket end for tests to `.accept()`/`.send()`/listen on).
 *
 * Always attaches `DEFAULT_TEST_ORIGIN` as the `Origin` header unless the
 * caller already set one (via `init.headers`) or explicitly passes
 * `originOverride: null` to test finding 11's "Origin required" behavior
 * with no Origin at all. This exists so finding 11's fix (Origin is now
 * REQUIRED once `ALLOWED_ORIGINS` is configured, which the test bindings
 * always do) doesn't force every pre-existing lobby/ws test call in this
 * suite to start passing an Origin header by hand.
 */
export async function callWorker(
  path: string,
  init: RequestInit = {},
  options: {
    originOverride?: string | null;
    ip?: string;
    /** Residual 4: when `true`, never sets `CF-Connecting-IP` at all
     * (not even the usual per-call random fallback below) — for tests
     * exercising the dedicated no-IP rate-limit bucket. */
    omitIp?: boolean;
  } = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  const origin =
    options.originOverride !== undefined
      ? options.originOverride
      : (headers.get("Origin") ?? DEFAULT_TEST_ORIGIN);
  if (origin === null) headers.delete("Origin");
  else headers.set("Origin", origin);
  // Finding 9's `RateLimiter` Durable Object is keyed by `CF-Connecting-
  // IP` and PERSISTS across every `it()` in this test file (real DO
  // storage, not reset between test cases the way the old in-memory
  // buckets incidentally were between test FILES). Defaulting to a fresh
  // random "IP" per call — unless the caller already set one or a shared
  // one was explicitly passed via `options.ip` — means unrelated test
  // cases never contend for the same bucket, matching reality (distinct
  // test runs represent distinct real clients, not one client hammering
  // the same route thousands of times a second).
  if (options.omitIp) {
    headers.delete("CF-Connecting-IP");
  } else if (!headers.has("CF-Connecting-IP")) {
    headers.set("CF-Connecting-IP", options.ip ?? crypto.randomUUID());
  }
  return exports.default.fetch(
    new Request(`http://test${path}`, { ...init, headers }),
  );
}

export async function jsonBody<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/** Mints a real identity token (finding 1) for `playerId`, signed with the
 * same `IDENTITY_HMAC_SECRET` the running Worker verifies against
 * (`vitest.config.ts`'s `TEST_BINDINGS`) — stands in for `apps/web`'s
 * `POST /api/lobby/identity` route, which would mint this after verifying
 * a real Privy login (or issuing a dev guest identity).
 *
 * Review finding #2 (BLOCKER): `wallets` defaults to `[]` (a guest-shaped
 * identity — most of this suite's tests exercise lobby/match plumbing
 * unrelated to pending-card ownership and don't need a real wallet) —
 * pass `opts.wallets` explicitly for any test that DOES exercise a
 * pending-card claim end-to-end. */
export async function mintIdentityToken(
  playerId: string,
  opts: { expiresInSeconds?: number; wallets?: string[] } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return mintIdentity(
    {
      sub: playerId,
      wallets: opts.wallets ?? [],
      iat: now,
      exp: now + (opts.expiresInSeconds ?? 300),
      aud: "gom-lobby",
      typ: "identity",
    },
    testEnv.IDENTITY_HMAC_SECRET,
  );
}

export function authHeader(identityToken: string): Record<string, string> {
  return { Authorization: `Bearer ${identityToken}` };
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
  ws: WebSocket | null;
}

/**
 * Opens a match WebSocket for one seat, exactly the way a browser client
 * would per `@gom/protocol`'s `formatWsSubprotocol` contract: `Sec-
 * WebSocket-Protocol: gom.v<N>, identity.<token>[, ticket.<token>]` — no
 * `?playerId=` on the URL at all anymore (finding 1: the identity token's
 * `sub` is the only source of truth for who is connecting). Pass
 * `ticketToken` for a fresh connect, omit it for a reconnect.
 *
 * Does NOT throw on a non-101 response (unlike the old version) — several
 * regression tests (findings 1/2/5/11) specifically assert on a REJECTED
 * upgrade's status code, so a caller that expects success should assert
 * `response.status === 101` itself; `ws` is `null` whenever the upgrade
 * didn't produce one.
 */
export async function openMatchSocket(options: {
  matchId: string;
  identityToken: string;
  ticketToken?: string;
  origin?: string | null;
  protocolVersion?: number;
}): Promise<OpenSocketResult> {
  const { matchId, identityToken, ticketToken, origin, protocolVersion } =
    options;
  // A custom `protocolVersion` (used only by version-mismatch tests) is
  // built by hand instead of through `formatWsSubprotocol` — that helper
  // always stamps the real `PROTOCOL_VERSION`, which is the whole point
  // it's testing against.
  const subprotocol =
    protocolVersion !== undefined
      ? `gom.v${protocolVersion}, identity.${identityToken}${
          ticketToken ? `, ticket.${ticketToken}` : ""
        }`
      : formatWsSubprotocol(identityToken, ticketToken);
  const headers = new Headers({
    Upgrade: "websocket",
    "Sec-WebSocket-Protocol": subprotocol,
  });

  const response = await callWorker(
    `/match/${matchId}/ws`,
    { headers },
    { originOverride: origin },
  );
  const ws = response.webSocket ?? null;
  if (response.status === 101 && ws) {
    ws.accept();
    // Attach the persistent message queue IMMEDIATELY — see `ensureQueue`'s
    // doc comment. Anything `MatchRoom` pushes to this seat from this
    // point on (including the `welcome` this same call already triggered
    // server-side) is captured, however many `nextMessage()` calls away
    // the caller's first read of it might be.
    ensureQueue(ws);
  }
  return { response, ws };
}

/** Same as `openMatchSocket`, but throws if the upgrade didn't succeed —
 * for the (majority of) tests that only care about the happy path and
 * want a loud failure rather than a null-`ws` footgun. */
export async function openMatchSocketOrThrow(
  options: Parameters<typeof openMatchSocket>[0],
): Promise<{ response: Response; ws: WebSocket }> {
  const { response, ws } = await openMatchSocket(options);
  if (response.status !== 101 || !ws) {
    const body = await response
      .clone()
      .text()
      .catch(() => "<no body>");
    throw new Error(
      `openMatchSocketOrThrow: expected a 101 upgrade, got ${response.status}: ${body}`,
    );
  }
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
  /** Finding 1: every WS connect (fresh or reconnect) also needs the
   * connecting seat's identity token, not just its ticket. */
  identityTokenP1: string;
  identityTokenP2: string;
}

/** Runs the full lobby happy path (create -> join p1 -> join p2 -> ready
 * p1 -> ready p2) and returns both seats' tickets and identity tokens —
 * the shared setup every WebSocket-level test in this suite needs before
 * it can open a match connection. Every HTTP call is authenticated with a
 * real identity token (finding 1) instead of a body/query `playerId`. */
export async function setUpReadyMatch(
  playerIds: [string, string] = ["p1", "p2"],
): Promise<ReadyMatch> {
  const [p1, p2] = playerIds;
  const deck = buildStarterDeck();
  const identityTokenP1 = await mintIdentityToken(p1);
  const identityTokenP2 = await mintIdentityToken(p2);

  const createRes = await callWorker("/lobby", {
    method: "POST",
    headers: authHeader(identityTokenP1),
  });
  const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);

  await callWorker(`/lobby/${roomCode}/join`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...authHeader(identityTokenP1),
    },
    body: JSON.stringify({ deck }),
  });
  await callWorker(`/lobby/${roomCode}/join`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...authHeader(identityTokenP2),
    },
    body: JSON.stringify({ deck }),
  });

  const readyP1Res = await callWorker(`/lobby/${roomCode}/ready`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...authHeader(identityTokenP1),
    },
    body: JSON.stringify({}),
  });
  // p1's own `ready` call never carries a ticket (p2 hasn't readied yet at
  // this point) — its body is uninteresting here; p1 gets its ticket from
  // the `pollP1` request below instead.
  await jsonBody<LobbyStateResponse>(readyP1Res);

  const readyP2Res = await callWorker(`/lobby/${roomCode}/ready`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...authHeader(identityTokenP2),
    },
    body: JSON.stringify({}),
  });
  const readyP2 = await jsonBody<LobbyStateResponse>(readyP2Res);

  const pollP1Res = await callWorker(`/lobby/${roomCode}`, {
    headers: authHeader(identityTokenP1),
  });
  const pollP1 = await jsonBody<LobbyStateResponse>(pollP1Res);

  if (!readyP2.matchId || !readyP2.ticket || !pollP1.ticket) {
    throw new Error("setUpReadyMatch: match did not start as expected");
  }

  return {
    roomCode,
    matchId: readyP2.matchId,
    ticketP1: pollP1.ticket,
    ticketP2: readyP2.ticket,
    identityTokenP1,
    identityTokenP2,
  };
}

function sendCommand(ws: WebSocket, body: unknown): void {
  ws.send(JSON.stringify(body));
}

/** Drives a fresh ready match to completion via the simplest legal
 * command that ends a match in any phase: `Concede` (legal from mulligan
 * onward — see `checkConcede`). Exercises the real lobby -> WebSocket ->
 * `applyCommand` -> `MatchEnded` -> flush-trigger path exactly as a real
 * client would, rather than reaching into DO internals to fabricate a
 * gameOver state. Shared by `persistence.test.ts` and `alarms.test.ts`. */
export async function playToConcede(): Promise<{
  matchId: string;
  loserId: string;
  winnerId: string;
}> {
  const { matchId, ticketP1, ticketP2, identityTokenP1, identityTokenP2 } =
    await setUpReadyMatch(["p1", "p2"]);

  const { ws: wsP1 } = await openMatchSocketOrThrow({
    matchId,
    identityToken: identityTokenP1,
    ticketToken: ticketP1,
  });
  await nextMessage<WelcomeMsg>(wsP1);
  const { ws: wsP2 } = await openMatchSocketOrThrow({
    matchId,
    identityToken: identityTokenP2,
    ticketToken: ticketP2,
  });
  await nextMessage<WelcomeMsg>(wsP2);

  sendCommand(wsP1, {
    v: 1,
    clientSeq: 0,
    matchId,
    command: { type: "Concede", playerId: "p1" },
  });

  const eventsP1 = await nextMessage<EventsMsg>(wsP1);
  if (!eventsP1.events.some((e) => e.type === "MatchEnded")) {
    throw new Error("playToConcede: MatchEnded event never arrived");
  }

  return { matchId, loserId: "p1", winnerId: "p2" };
}

/** Sets up a ready match, connects both seats, and mulligans both (keeping
 * every card — zero redraws, fully deterministic) so the match is in
 * `main` phase with a turn timer already scheduled. Returns everything a
 * timer test needs: both sockets, both player ids in turn order, and the
 * `MatchRoom` stub for forcing its alarm via `runDurableObjectAlarm`.
 * Shared by `alarms.test.ts` and `persistence.test.ts` (findings 7/8). */
export async function setUpMainPhaseMatch(): Promise<{
  matchId: string;
  sockets: Record<"p1" | "p2", WebSocket>;
  firstPlayerId: "p1" | "p2";
  secondPlayerId: "p1" | "p2";
  stub: DurableObjectStub;
}> {
  const { matchId, ticketP1, ticketP2, identityTokenP1, identityTokenP2 } =
    await setUpReadyMatch();

  const { ws: wsP1 } = await openMatchSocketOrThrow({
    matchId,
    identityToken: identityTokenP1,
    ticketToken: ticketP1,
  });
  const welcomeP1 = await nextMessage<WelcomeMsg>(wsP1);
  const { ws: wsP2 } = await openMatchSocketOrThrow({
    matchId,
    identityToken: identityTokenP2,
    ticketToken: ticketP2,
  });
  const welcomeP2 = await nextMessage<WelcomeMsg>(wsP2);

  const firstPlayerId = welcomeP1.view.activePlayerId as "p1" | "p2";
  const secondPlayerId = (firstPlayerId === "p1" ? "p2" : "p1") as "p1" | "p2";
  const sockets: Record<"p1" | "p2", WebSocket> = { p1: wsP1, p2: wsP2 };
  const hands: Record<"p1" | "p2", string[]> = {
    p1: welcomeP1.view.self.hand.map((c) => c.instanceId),
    p2: welcomeP2.view.self.hand.map((c) => c.instanceId),
  };

  sendCommand(sockets[firstPlayerId], {
    v: 1,
    clientSeq: 0,
    matchId,
    command: {
      type: "Mulligan",
      playerId: firstPlayerId,
      keepInstanceIds: hands[firstPlayerId],
    },
  });
  await nextMessage(sockets[firstPlayerId]);
  await nextMessage(sockets[secondPlayerId]);

  sendCommand(sockets[secondPlayerId], {
    v: 1,
    clientSeq: 0,
    matchId,
    command: {
      type: "Mulligan",
      playerId: secondPlayerId,
      keepInstanceIds: hands[secondPlayerId],
    },
  });
  await nextMessage(sockets[secondPlayerId]);
  await nextMessage(sockets[firstPlayerId]);

  const stub = testEnv.MATCH_ROOM.get(testEnv.MATCH_ROOM.idFromName(matchId));

  return { matchId, sockets, firstPlayerId, secondPlayerId, stub };
}

/** Finding 7: drives a match all the way to a `"timeout"` `MatchEnded` —
 * three consecutive turn-timeout alarms for the SAME player (see
 * `MAX_CONSECUTIVE_TIMEOUTS`), exactly the escalation path
 * `alarms.test.ts`'s own timeout test exercises, factored out so
 * `persistence.test.ts`'s replay-guarantee test can cover this ending
 * too. */
export async function playToTimeout(): Promise<{ matchId: string }> {
  const { matchId, sockets, firstPlayerId, secondPlayerId, stub } =
    await setUpMainPhaseMatch();

  let secondClientSeq = 1; // clientSeq 0 was this seat's mulligan.
  for (let strike = 1; strike <= 2; strike++) {
    await runDurableObjectAlarm(stub);
    await nextMessage(sockets[firstPlayerId]);
    await nextMessage(sockets[secondPlayerId]);

    sendCommand(sockets[secondPlayerId], {
      v: 1,
      clientSeq: secondClientSeq,
      matchId,
      command: { type: "EndTurn", playerId: secondPlayerId },
    });
    await nextMessage<EventsMsg>(sockets[secondPlayerId]);
    await nextMessage(sockets[firstPlayerId]);
    secondClientSeq += 1;
  }

  await runDurableObjectAlarm(stub);
  await nextMessage<EventsMsg>(sockets[firstPlayerId]); // synthesized EndTurn
  await nextMessage<EventsMsg>(sockets[secondPlayerId]);
  const matchEndOnFirst = await nextMessage<EventsMsg>(sockets[firstPlayerId]);
  await nextMessage<EventsMsg>(sockets[secondPlayerId]);
  if (
    !matchEndOnFirst.events.some(
      (e) => e.type === "MatchEnded" && e.reason === "timeout",
    )
  ) {
    throw new Error("playToTimeout: match did not end with reason=timeout");
  }

  return { matchId };
}

/** Finding 7: drives a match to a no-fault `"aborted"` `MatchEnded` via
 * the 2-hour room-expiry safety net — reaches into DO storage to make
 * that deadline due immediately (the same white-box technique
 * `alarms.test.ts`'s own room-expiry test uses) rather than waiting 2
 * real hours. */
export async function playToAbort(): Promise<{ matchId: string }> {
  const { matchId, sockets, firstPlayerId, stub } = await setUpMainPhaseMatch();

  const { runInDurableObject } = await import("cloudflare:test");
  await runInDurableObject(stub, async (_instance, state) => {
    const timers = state.storage.kv.get<Record<string, unknown>>("timers")!;
    state.storage.kv.put("timers", {
      ...timers,
      turnTimeoutAt: null,
      disconnectGraceAt: {},
      mulliganDeadlineAt: null,
      roomExpiryAt: Date.now(),
    });
  });

  await runDurableObjectAlarm(stub);
  const msg = await nextMessage<EventsMsg>(sockets[firstPlayerId]);
  if (
    !msg.events.some((e) => e.type === "MatchEnded" && e.reason === "aborted")
  ) {
    throw new Error("playToAbort: match did not end with reason=aborted");
  }

  return { matchId };
}

/** Finding 7: drives a match to completion via the mulligan-timeout
 * auto-keep path (both seats never mulligan; the 45s deadline auto-keeps
 * for both), then a normal `Concede` once in `main` phase — this
 * specifically exercises a SERVER-SYNTHESIZED `Mulligan` command landing
 * in the replay log alongside a client-issued one, per finding 7's ask
 * for "mulligan-timeout" replay coverage. */
export async function playToMulliganTimeoutThenConcede(): Promise<{
  matchId: string;
}> {
  const { matchId, ticketP1, ticketP2, identityTokenP1, identityTokenP2 } =
    await setUpReadyMatch();

  const { ws: wsP1 } = await openMatchSocketOrThrow({
    matchId,
    identityToken: identityTokenP1,
    ticketToken: ticketP1,
  });
  await nextMessage<WelcomeMsg>(wsP1);
  const { ws: wsP2 } = await openMatchSocketOrThrow({
    matchId,
    identityToken: identityTokenP2,
    ticketToken: ticketP2,
  });
  await nextMessage<WelcomeMsg>(wsP2);

  const stub = testEnv.MATCH_ROOM.get(testEnv.MATCH_ROOM.idFromName(matchId));
  await runDurableObjectAlarm(stub); // auto-mulligan (keep-all) for both seats
  await nextMessage<EventsMsg>(wsP1);
  await nextMessage<EventsMsg>(wsP2);

  sendCommand(wsP1, {
    v: 1,
    clientSeq: 0,
    matchId,
    command: { type: "Concede", playerId: "p1" },
  });
  const eventsP1 = await nextMessage<EventsMsg>(wsP1);
  if (!eventsP1.events.some((e) => e.type === "MatchEnded")) {
    throw new Error(
      "playToMulliganTimeoutThenConcede: MatchEnded event never arrived",
    );
  }

  return { matchId };
}
