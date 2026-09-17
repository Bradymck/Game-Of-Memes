import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGameClient, type GameClientStatus } from "../gameClient";

/**
 * A minimal, spec-shaped WebSocket double: real event-listener surface
 * (`addEventListener`/`removeEventListener`), a `sent` log of every frame
 * `gameClient.ts` actually wrote (so tests assert on the REAL serialized
 * wire shape, not an internal call), and `emitMessage`/`emitClose` helpers
 * a test uses to play the SERVER's side of the conversation. Every
 * constructed instance is recorded on the static `instances` array so a
 * test can grab `FakeWebSocket.instances[n]` after `gameClient.ts`
 * reconnects and constructs a brand new one — a real `WebSocket` object
 * can't be reused across a reconnect either.
 */
class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readonly protocols: string[];
  readyState = FakeWebSocket.OPEN;
  sent: unknown[] = [];
  closed: { code?: number; reason?: string } | null = null;

  private listeners: Record<string, Array<(event: unknown) => void>> = {};

  constructor(url: string, protocols: string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, cb: (event: unknown) => void): void {
    (this.listeners[type] ??= []).push(cb);
  }

  removeEventListener(type: string, cb: (event: unknown) => void): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((l) => l !== cb);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(code = 1000, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.emitClose(code, reason);
  }

  /** Plays a server->client message frame. */
  emitMessage(payload: unknown): void {
    const data = JSON.stringify(payload);
    for (const cb of this.listeners.message ?? []) cb({ data });
  }

  /** Simulates the socket going away (server-initiated close, or a
   * network drop) — distinct from `.close()` (a CLIENT-initiated close)
   * only in that it doesn't force `readyState` first, mirroring a real
   * abnormal closure that can arrive at any readyState. */
  emitClose(code: number, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED;
    for (const cb of this.listeners.close ?? []) cb({ code, reason });
  }
}

const VIEW_FIXTURE = {
  matchId: "m1",
  contentVersion: "0.0.0",
  phase: "main" as const,
  turnNumber: 1,
  activePlayerId: "p1",
  you: "p1",
  winnerId: null,
  self: {
    heroHealth: 30,
    heroArmor: 0,
    mana: 1,
    maxMana: 1,
    hand: [],
    board: [],
    graveyard: [],
    artifact: null,
    deckCount: 26,
    fatigueCounter: 0,
    hasMulliganed: true,
  },
  opponent: {
    id: "p2",
    heroHealth: 30,
    heroArmor: 0,
    mana: 1,
    maxMana: 1,
    handCount: 4,
    board: [],
    graveyard: [],
    artifact: null,
    deckCount: 26,
    fatigueCounter: 0,
  },
};

function welcomeMessage(overrides: Record<string, unknown> = {}) {
  return {
    type: "welcome",
    v: 1,
    serverSeq: 0,
    view: VIEW_FIXTURE,
    deadlineAt: null,
    lastAppliedClientSeq: -1,
    ...overrides,
  };
}

function makeClient(
  overrides: Partial<Parameters<typeof createGameClient>[0]> = {},
) {
  FakeWebSocket.instances = [];
  const onView = vi.fn();
  const onEvents = vi.fn();
  const onStatus = vi.fn();
  const onRejected = vi.fn();
  const getIdentityToken = vi.fn().mockResolvedValue("fresh-identity-token");

  const client = createGameClient({
    wsUrl: "ws://localhost:8787",
    matchId: "match-1",
    identityToken: "identity-token-1",
    ticket: "ticket-1",
    getIdentityToken,
    onView,
    onEvents,
    onStatus,
    onRejected,
    WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
    backoff: { baseMs: 10, maxMs: 40, factor: 2 },
    ...overrides,
  });

  return { client, onView, onEvents, onStatus, onRejected, getIdentityToken };
}

describe("createGameClient", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("connects with the exact handshake protocols: version, identity, and ticket, in order", () => {
    const { client } = makeClient();
    client.connect();

    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toBe("ws://localhost:8787/match/match-1/ws");
    expect(ws.protocols).toEqual([
      "gom.v1",
      "identity.identity-token-1",
      "ticket.ticket-1",
    ]);
  });

  it("a welcome message sets status to open and calls onView with serverSeq/deadlineAt", () => {
    const { client, onView, onStatus } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;

    ws.emitMessage(welcomeMessage({ serverSeq: 5, deadlineAt: 1_000 }));

    expect(onStatus).toHaveBeenCalledWith("connecting");
    expect(onStatus).toHaveBeenCalledWith("open");
    expect(client.status).toBe("open");
    expect(onView).toHaveBeenCalledTimes(1);
    expect(onView).toHaveBeenCalledWith(VIEW_FIXTURE, {
      serverSeq: 5,
      deadlineAt: 1_000,
    });
  });

  it("applies multiple events messages in order via onEvents, forwarding ackClientSeq and deadlineAt", () => {
    const { client, onEvents } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage());

    ws.emitMessage({
      type: "events",
      v: 1,
      serverSeq: 1,
      ackClientSeq: 0,
      events: [{ type: "TurnStarted", playerId: "p1", turnNumber: 2 }],
      deadlineAt: 2_000,
    });
    ws.emitMessage({
      type: "events",
      v: 1,
      serverSeq: 2,
      events: [{ type: "CardDrawn", playerId: "p2", hidden: true }],
      deadlineAt: 2_000,
    });

    expect(onEvents).toHaveBeenCalledTimes(2);
    expect(onEvents.mock.calls[0]).toEqual([
      [{ type: "TurnStarted", playerId: "p1", turnNumber: 2 }],
      { serverSeq: 1, ackClientSeq: 0, deadlineAt: 2_000 },
    ]);
    expect(onEvents.mock.calls[1]).toEqual([
      [{ type: "CardDrawn", playerId: "p2", hidden: true }],
      { serverSeq: 2, ackClientSeq: undefined, deadlineAt: 2_000 },
    ]);
  });

  it("clientSeq starts at 0 after a fresh welcome (lastAppliedClientSeq: -1) and increments by one per submit", () => {
    const { client } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage({ lastAppliedClientSeq: -1 }));

    const first = client.submit({ type: "EndTurn", playerId: "p1" });
    const second = client.submit({ type: "EndTurn", playerId: "p1" });

    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(ws.sent).toEqual([
      {
        v: 1,
        clientSeq: 0,
        matchId: "match-1",
        command: { type: "EndTurn", playerId: "p1" },
      },
      {
        v: 1,
        clientSeq: 1,
        matchId: "match-1",
        command: { type: "EndTurn", playerId: "p1" },
      },
    ]);
  });

  it("resumes clientSeq from a reconnect's welcome.lastAppliedClientSeq, not from 0", () => {
    const { client } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage({ lastAppliedClientSeq: 4 }));

    const result = client.submit({ type: "EndTurn", playerId: "p1" });

    expect(result).toEqual({ ok: true });
    expect(ws.sent).toEqual([
      {
        v: 1,
        clientSeq: 5,
        matchId: "match-1",
        command: { type: "EndTurn", playerId: "p1" },
      },
    ]);
  });

  it("calls onRejected with the code/reason/clientSeq from a rejected message", () => {
    const { client, onRejected } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage());

    ws.emitMessage({
      type: "rejected",
      v: 1,
      clientSeq: 0,
      reason: "It is not your turn.",
      code: "NOT_YOUR_TURN",
    });

    expect(onRejected).toHaveBeenCalledWith({
      code: "NOT_YOUR_TURN",
      reason: "It is not your turn.",
      clientSeq: 0,
    });
  });

  it("a duplicate message resumes clientSeq numbering from duplicate.clientSeq + 1", () => {
    const { client } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage({ lastAppliedClientSeq: -1 }));

    ws.emitMessage({ type: "duplicate", v: 1, clientSeq: 5 });
    client.submit({ type: "EndTurn", playerId: "p1" });

    expect(ws.sent).toEqual([
      {
        v: 1,
        clientSeq: 6,
        matchId: "match-1",
        command: { type: "EndTurn", playerId: "p1" },
      },
    ]);
  });

  it("submit() returns ok:false without sending anything when the socket isn't open", () => {
    const { client } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage());
    ws.readyState = FakeWebSocket.CLOSED;

    const result = client.submit({ type: "EndTurn", playerId: "p1" });

    expect(result).toEqual({ ok: false, reason: "socket is not open" });
    expect(ws.sent).toHaveLength(0);
  });

  it("reconnects with exponential backoff on an unexpected close, using identity-only protocols (no ticket), then sends the missed-tail 'since' request", async () => {
    vi.useFakeTimers();
    const { client, getIdentityToken, onStatus } = makeClient();
    client.connect();
    const first = FakeWebSocket.instances[0]!;
    first.emitMessage(welcomeMessage({ serverSeq: 3 }));

    first.emitClose(1006, "abnormal closure");
    expect(onStatus).toHaveBeenCalledWith("reconnecting");

    await vi.advanceTimersByTimeAsync(10); // backoff.baseMs
    expect(getIdentityToken).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const second = FakeWebSocket.instances[1]!;
    expect(second.protocols).toEqual([
      "gom.v1",
      "identity.fresh-identity-token",
    ]);

    second.emitMessage(
      welcomeMessage({ serverSeq: 3, lastAppliedClientSeq: 1 }),
    );

    expect(second.sent).toEqual([{ type: "since", v: 1, lastSeenSeq: 3 }]);
    expect(client.status).toBe("open");
  });

  it("an evicted close (4001) stops reconnecting", async () => {
    vi.useFakeTimers();
    const { client, onStatus } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage());

    ws.emitClose(4001, "replaced by a newer connection");

    expect(onStatus).toHaveBeenCalledWith("evicted");
    expect(client.status).toBe("evicted");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("a MatchEnded event stops reconnecting on the next close", async () => {
    vi.useFakeTimers();
    const { client, onStatus } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage());

    ws.emitMessage({
      type: "events",
      v: 1,
      serverSeq: 1,
      events: [{ type: "MatchEnded", reason: "concede", winnerId: "p2" }],
      deadlineAt: null,
    });
    ws.emitClose(1000, "match over");

    expect(onStatus).toHaveBeenCalledWith("ended");
    expect(client.status).toBe("ended");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("disconnect() closes the socket and never reconnects", async () => {
    vi.useFakeTimers();
    const { client, onStatus } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage());

    client.disconnect();

    expect(onStatus).toHaveBeenCalledWith("closed");
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
