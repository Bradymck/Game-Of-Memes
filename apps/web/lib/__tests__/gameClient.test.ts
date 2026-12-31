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
    // First frame is always the finding-6 backfill request every welcome
    // now sends (`lastSeenSeq: -1` since this is this instance's very
    // first welcome) — see gameClient.ts's "welcome" case doc comment.
    expect(ws.sent).toEqual([
      { type: "since", v: 1, lastSeenSeq: -1 },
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
      { type: "since", v: 1, lastSeenSeq: -1 },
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
      { type: "since", v: 1, lastSeenSeq: -1 },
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
    // Only the welcome-triggered `since` backfill request went out before
    // the socket was forced closed — the submit itself sent nothing.
    expect(ws.sent).toEqual([{ type: "since", v: 1, lastSeenSeq: -1 }]);
  });

  it("finding 1: a rejected command with a clientSeq rolls nextClientSeq back so the next submit resends the SAME seq", () => {
    const { client, onRejected } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage({ lastAppliedClientSeq: -1 }));

    // Optimistically advances nextClientSeq to 1, then the server rejects
    // clientSeq 0 (e.g. a stale/illegal command).
    client.submit({ type: "EndTurn", playerId: "p1" });
    ws.emitMessage({
      type: "rejected",
      v: 1,
      clientSeq: 0,
      reason: "not your turn",
      code: "NOT_YOUR_TURN",
    });
    expect(onRejected).toHaveBeenCalledWith({
      code: "NOT_YOUR_TURN",
      reason: "not your turn",
      clientSeq: 0,
    });

    // Without the fix, this would send clientSeq 1 (permanently ahead of
    // the server's still-unmoved lastAppliedClientSeq of -1) and every
    // later command would look like FUTURE_SEQ forever.
    client.submit({ type: "PlayCard", playerId: "p1", instanceId: "c1" });

    expect(ws.sent.slice(1)).toEqual([
      {
        v: 1,
        clientSeq: 0,
        matchId: "match-1",
        command: { type: "EndTurn", playerId: "p1" },
      },
      {
        v: 1,
        clientSeq: 0,
        matchId: "match-1",
        command: { type: "PlayCard", playerId: "p1", instanceId: "c1" },
      },
    ]);
  });

  it("finding 1: a transport-level rejected with no clientSeq does not touch nextClientSeq numbering", () => {
    const { client } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage({ lastAppliedClientSeq: -1 }));

    client.submit({ type: "EndTurn", playerId: "p1" }); // clientSeq 0
    ws.emitMessage({
      type: "rejected",
      v: 1,
      reason: "frame too large",
      code: "FRAME_TOO_LARGE",
    });
    client.submit({ type: "EndTurn", playerId: "p1" });

    expect(ws.sent.slice(1)).toEqual([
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

  it("finding 2: drops an events batch whose serverSeq is <= the highest already seen", () => {
    const { client, onEvents } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitMessage(welcomeMessage({ serverSeq: 5 }));
    onEvents.mockClear(); // ignore anything paired with the welcome itself

    ws.emitMessage({
      type: "events",
      v: 1,
      serverSeq: 8,
      events: [{ type: "TurnStarted", playerId: "p1", turnNumber: 3 }],
      deadlineAt: null,
    });
    expect(onEvents).toHaveBeenCalledTimes(1);

    // A duplicate/overlapping delivery of the SAME (or an already-covered)
    // terminal serverSeq — e.g. a live broadcast racing the `since` reply
    // this welcome triggered — must never reach onEvents a second time.
    ws.emitMessage({
      type: "events",
      v: 1,
      serverSeq: 8,
      events: [{ type: "TurnStarted", playerId: "p1", turnNumber: 3 }],
      deadlineAt: null,
    });
    ws.emitMessage({
      type: "events",
      v: 1,
      serverSeq: 6,
      events: [{ type: "CardDrawn", playerId: "p1", hidden: true }],
      deadlineAt: null,
    });

    expect(onEvents).toHaveBeenCalledTimes(1);

    // Genuinely new content (a higher serverSeq) still comes through.
    ws.emitMessage({
      type: "events",
      v: 1,
      serverSeq: 9,
      events: [{ type: "CardDrawn", playerId: "p2", hidden: true }],
      deadlineAt: null,
    });
    expect(onEvents).toHaveBeenCalledTimes(2);
  });

  it("reconnects with exponential backoff on an unexpected close, using identity-only protocols (no ticket), then sends the missed-tail 'since' request for what it actually received", async () => {
    vi.useFakeTimers();
    const { client, getIdentityToken, onStatus } = makeClient();
    client.connect();
    const first = FakeWebSocket.instances[0]!;
    first.emitMessage(welcomeMessage({ serverSeq: -1 }));
    // A live event actually arrives and is applied BEFORE the disconnect
    // — this is what `highestSeenServerSeq` must track (never merely a
    // welcome's own reported `serverSeq`, which is a VIEW-level fact, not
    // a claim this client has received the events behind it — see
    // gameClient.ts's `"welcome"` case doc comment for the real reload
    // bug this distinction fixes).
    first.emitMessage({
      type: "events",
      v: 1,
      serverSeq: 3,
      events: [{ type: "TurnStarted", playerId: "p1", turnNumber: 2 }],
      deadlineAt: null,
    });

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

  it("finding 2 regression: a since-reply whose terminal serverSeq exactly matches the welcome's own reported serverSeq is NOT dropped (the real post-reload stats-loss bug)", () => {
    const { client, onEvents } = makeClient();
    client.connect();
    const ws = FakeWebSocket.instances[0]!;
    // A fresh connect into an already-active match with lots of prior
    // history — the welcome's own `serverSeq` (20) must NEVER be treated
    // as "already received events for", or the since-reply below would be
    // wrongly dropped as a duplicate on every single reload.
    ws.emitMessage(welcomeMessage({ serverSeq: 20, lastAppliedClientSeq: -1 }));
    expect(ws.sent).toEqual([{ type: "since", v: 1, lastSeenSeq: -1 }]);

    // The since-reply legitimately reports the SAME terminal serverSeq
    // (20) as the welcome — nothing new happened in between — but its
    // `events` are the full backfill this client has never actually
    // received.
    const backfill = [
      {
        type: "CardPlayed",
        playerId: "p1",
        instanceId: "c1",
        definitionId: "def1",
      },
    ];
    ws.emitMessage({
      type: "events",
      v: 1,
      serverSeq: 20,
      events: backfill,
      deadlineAt: null,
    });

    expect(onEvents).toHaveBeenCalledTimes(1);
    expect(onEvents).toHaveBeenCalledWith(backfill, {
      serverSeq: 20,
      ackClientSeq: undefined,
      deadlineAt: null,
    });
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

  it("finding 7: gives up after repeated reconnect failures, transitioning to closed with a reason", async () => {
    vi.useFakeTimers();
    const { client, onStatus, getIdentityToken } = makeClient();
    client.connect();

    // Every attempt fails immediately (never reaches "open") — drives the
    // attempt counter all the way to the cap without ever resetting it.
    for (let i = 0; i < 9 && client.status !== "closed"; i++) {
      const latest = FakeWebSocket.instances.at(-1)!;
      latest.emitClose(1006, "abnormal closure");
      await vi.advanceTimersByTimeAsync(40); // >= backoff.maxMs
    }

    expect(client.status).toBe("closed");
    expect(onStatus).toHaveBeenCalledWith(
      "closed",
      "gave up reconnecting after repeated failures",
    );
    const socketCountAtGiveUp = FakeWebSocket.instances.length;
    const identityCallsAtGiveUp = getIdentityToken.mock.calls.length;

    // Never tries again after giving up — a disposed-by-cap client is
    // terminal, same as an explicit disconnect().
    await vi.advanceTimersByTimeAsync(1_000_000);
    expect(FakeWebSocket.instances).toHaveLength(socketCountAtGiveUp);
    expect(getIdentityToken).toHaveBeenCalledTimes(identityCallsAtGiveUp);
  });

  it("finding 7: a 429 from getIdentityToken waits the longer rate-limit cooldown instead of the normal backoff", async () => {
    vi.useFakeTimers();
    const { client, getIdentityToken } = makeClient();
    client.connect();
    const first = FakeWebSocket.instances[0]!;
    first.emitMessage(welcomeMessage());

    getIdentityToken.mockRejectedValueOnce(
      Object.assign(new Error("rate limited"), { status: 429 }),
    );
    first.emitClose(1006, "abnormal closure");

    // The normal backoff.baseMs (10ms) elapses and the mint attempt fails
    // with 429 — must NOT retry again almost immediately afterward.
    await vi.advanceTimersByTimeAsync(10);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeWebSocket.instances).toHaveLength(1);

    // The full rate-limit cooldown elapses — now it retries.
    await vi.advanceTimersByTimeAsync(14_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it("finding 11: connect() with no ticket opens identity-only protocols on the FIRST connection, not just reconnects", () => {
    const { client } = makeClient({ ticket: undefined });
    client.connect();

    const ws = FakeWebSocket.instances[0]!;
    expect(ws.protocols).toEqual(["gom.v1", "identity.identity-token-1"]);
  });
});
