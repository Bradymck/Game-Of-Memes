import { runInDurableObject } from "cloudflare:test";
import type { ServerMessage } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import {
  authHeader,
  buildStarterDeck,
  callWorker,
  jsonBody,
  mintIdentityToken,
  nextMessage,
  openMatchSocket,
  openMatchSocketOrThrow,
  setUpReadyMatch,
  testEnv,
} from "./helpers";
import type { CreateLobbyResponse, LobbyStateResponse } from "@gom/protocol";

type EventsMsg = Extract<ServerMessage, { type: "events" }>;
type RejectedMsg = Extract<ServerMessage, { type: "rejected" }>;
type DuplicateMsg = Extract<ServerMessage, { type: "duplicate" }>;
type WelcomeMsg = Extract<ServerMessage, { type: "welcome" }>;

function send(ws: WebSocket, body: unknown): void {
  ws.send(JSON.stringify(body));
}

function waitForClose(ws: WebSocket, timeoutMs = 2_000): Promise<CloseEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("waitForClose: timed out")),
      timeoutMs,
    );
    ws.addEventListener(
      "close",
      (event) => {
        clearTimeout(timer);
        resolve(event);
      },
      { once: true },
    );
  });
}

describe("ticket replay", () => {
  it("rejects a second WebSocket upgrade using the same already-consumed ticket", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();

    const first = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    expect(first.response.status).toBe(101);

    // Re-presenting the SAME single-use ticket must never succeed, even
    // though the ticket's signature/expiry are still individually valid —
    // the DO's own `usedJtis` bookkeeping is what catches this, not
    // `verifyTicket`'s stateless checks.
    const replay = await openMatchSocket({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    expect(replay.response.status).not.toBe(101);
    expect(replay.ws).toBeNull();
    expect([401, 404, 409]).toContain(replay.response.status);
  });
});

describe("seat eviction (finding 3: identity-based, no reconnect token)", () => {
  it("reconnecting with the SAME identity evicts the first socket", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();

    const { ws: firstWs } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(firstWs);

    const firstClosed = waitForClose(firstWs);

    // Reconnect: same identity, NO ticket (finding 3 — tickets are only
    // for a fresh connect; the identity token alone authenticates a
    // reconnect now).
    const { ws: secondWs, response } = await openMatchSocket({
      matchId,
      identityToken: identityTokenP1,
    });
    expect(response.status).toBe(101);
    expect(secondWs).not.toBeNull();
    await nextMessage<WelcomeMsg>(secondWs!);

    const closeEvent = await firstClosed;
    expect(closeEvent.code).toBe(4001);
  });

  it("a DIFFERENT identity can never take another seat, even holding a valid ticket for THAT match (wrong seat)", async () => {
    const { matchId, ticketP1 } = await setUpReadyMatch();
    // An attacker with their own, otherwise-valid identity tries to
    // present p1's ticket as if it were theirs. `MatchRoom`/`index.ts`
    // require the ticket's own `playerId` claim to equal the connecting
    // identity's `sub` — an attacker cannot satisfy that without also
    // controlling p1's identity token, which they don't.
    const attacker = await mintIdentityToken("attacker-not-a-seat");
    const { response, ws } = await openMatchSocket({
      matchId,
      identityToken: attacker,
      ticketToken: ticketP1,
    });
    expect(response.status).toBe(401);
    expect(ws).toBeNull();
  });

  it("a DIFFERENT identity cannot reconnect to a seat that isn't theirs", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });

    const attacker = await mintIdentityToken("attacker-not-a-seat");
    const { response, ws } = await openMatchSocket({
      matchId,
      identityToken: attacker,
    });
    // Not one of this match's two player ids at all.
    expect(response.status).toBe(404);
    expect(ws).toBeNull();
  });
});

describe("wrong-matchId ticket (finding 15)", () => {
  it("rejects a ticket minted for a different match", async () => {
    const matchA = await setUpReadyMatch(["a1", "a2"]);
    const matchB = await setUpReadyMatch(["b1", "b2"]);

    const { response, ws } = await openMatchSocket({
      matchId: matchB.matchId,
      identityToken: matchA.identityTokenP1,
      ticketToken: matchA.ticketP1,
    });
    expect(response.status).toBe(401);
    expect(ws).toBeNull();
  });
});

describe("wrong seat", () => {
  it("rejects a command whose playerId doesn't match the connected seat", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    send(ws, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: { type: "EndTurn", playerId: "p2" },
    });
    const rejected = await nextMessage<RejectedMsg>(ws);
    expect(rejected.type).toBe("rejected");
    expect(rejected.code).toBe("WRONG_SEAT");
  });
});

// Finding 4: a client can never issue the server-only Timeout/Abort
// commands directly — MatchRoom rejects them before they ever reach
// applyCommand.
describe("server-only commands", () => {
  it("rejects a client-sent Timeout command", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    send(ws, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: { type: "Timeout", playerId: "p1" },
    });
    const rejected = await nextMessage<RejectedMsg>(ws);
    expect(rejected.code).toBe("SERVER_ONLY_COMMAND");
  });

  it("rejects a client-sent Abort command", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    send(ws, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: { type: "Abort" },
    });
    const rejected = await nextMessage<RejectedMsg>(ws);
    expect(rejected.code).toBe("SERVER_ONLY_COMMAND");
  });
});

describe("clientSeq sequencing (finding 12)", () => {
  it("acknowledges an exact-duplicate clientSeq with a distinct `duplicate` message, sent only to the sender, without re-applying it", async () => {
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

    const firstPlayerId = welcomeP1.view.activePlayerId;
    const secondPlayerId = firstPlayerId === "p1" ? "p2" : "p1";
    const active = firstPlayerId === "p1" ? wsP1 : wsP2;
    const other = firstPlayerId === "p1" ? wsP2 : wsP1;
    const activeHand = (
      firstPlayerId === "p1" ? welcomeP1 : welcomeP2
    ).view.self.hand.map((c) => c.instanceId);
    const otherHand = (
      firstPlayerId === "p1" ? welcomeP2 : welcomeP1
    ).view.self.hand.map((c) => c.instanceId);

    // Mulligan both (keep everything) to reach main phase.
    send(active, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: {
        type: "Mulligan",
        playerId: firstPlayerId,
        keepInstanceIds: activeHand,
      },
    });
    await nextMessage(active);
    await nextMessage(other);

    send(other, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: {
        type: "Mulligan",
        playerId: secondPlayerId,
        keepInstanceIds: otherHand,
      },
    });
    await nextMessage(other);
    await nextMessage(active);

    // Now in `main` phase, `firstPlayerId` (on `active`) is up. Send
    // EndTurn once, then RESEND the exact same clientSeq — the second
    // send must be acked via a `duplicate` message (never `events`), sent
    // ONLY to `active`, and `other` must receive NOTHING for the retry.
    send(active, {
      v: 1,
      clientSeq: 1,
      matchId,
      command: { type: "EndTurn", playerId: firstPlayerId },
    });
    const firstAck = await nextMessage<EventsMsg>(active);
    expect(firstAck.ackClientSeq).toBe(1);
    expect(firstAck.events.length).toBeGreaterThan(0);
    await nextMessage(other); // drain the broadcast to the other seat

    send(active, {
      v: 1,
      clientSeq: 1,
      matchId,
      command: { type: "EndTurn", playerId: firstPlayerId },
    });
    const retryAck = await nextMessage<DuplicateMsg>(active);
    expect(retryAck.type).toBe("duplicate");
    expect(retryAck.clientSeq).toBe(1);

    // `other` receives NOTHING from the retry (no spurious empty `events`
    // broadcast) — assert that within a short window nothing arrives.
    await expect(nextMessage(other, 150)).rejects.toThrow();
  }, 20_000);

  it("rejects a clientSeq that skips ahead (FUTURE_SEQ) instead of accepting and adopting it", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    // lastAppliedClientSeq starts at -1, so 0 is the only legal next
    // value. Jumping straight to 5 must be rejected, not applied.
    send(ws, {
      v: 1,
      clientSeq: 5,
      matchId,
      command: { type: "Mulligan", playerId: "p1", keepInstanceIds: [] },
    });
    const rejected = await nextMessage<RejectedMsg>(ws);
    expect(rejected.code).toBe("FUTURE_SEQ");

    // The correct next value (0) must STILL work afterward — a bad jump
    // must never permanently lock the seat (the pre-fix bug).
    send(ws, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: { type: "Concede", playerId: "p1" },
    });
    const ack = await nextMessage<EventsMsg>(ws);
    expect(ack.ackClientSeq).toBe(0);
  });

  it("rejects a stale (already-superseded) clientSeq with STALE_SEQ", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    send(ws, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: { type: "Mulligan", playerId: "p1", keepInstanceIds: [] },
    });
    await nextMessage(ws);

    // clientSeq 0 was already applied; anything less than the NEXT
    // expected value (1) that isn't the exact last-applied value (0,
    // which would be a `duplicate`) is stale. There is no clientSeq below
    // 0 to test directly, so this exercises the "already applied, now
    // asking to go further backward than the duplicate case" boundary via
    // a second command at seq 1 followed by a stale replay of 0.
    send(ws, {
      v: 1,
      clientSeq: 1,
      matchId,
      command: { type: "Concede", playerId: "p1" },
    });
    await nextMessage(ws);

    send(ws, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: { type: "Concede", playerId: "p1" },
    });
    const rejected = await nextMessage<RejectedMsg>(ws);
    expect(rejected.code).toBe("STALE_SEQ");
  });
});

describe("identity-gated lobby routes (finding 1)", () => {
  it("401s every lobby route with no Authorization header", async () => {
    const noAuthCreate = await callWorker("/lobby", { method: "POST" });
    expect(noAuthCreate.status).toBe(401);

    const noAuthJoin = await callWorker("/lobby/ABCDEF/join", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deck: buildStarterDeck() }),
    });
    expect(noAuthJoin.status).toBe(401);

    const noAuthReady = await callWorker("/lobby/ABCDEF/ready", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(noAuthReady.status).toBe(401);

    const noAuthGet = await callWorker("/lobby/ABCDEF");
    expect(noAuthGet.status).toBe(401);
  });

  it("401s a lobby route with a garbage bearer token", async () => {
    const res = await callWorker("/lobby", {
      method: "POST",
      headers: { Authorization: "Bearer not-a-real-token" },
    });
    expect(res.status).toBe(401);
  });

  it("identity A can never read identity B's ticket via GET /lobby/:code, even by supplying a playerId query param", async () => {
    const a = await mintIdentityToken("victim-a");
    const b = await mintIdentityToken("attacker-b");
    const deck = buildStarterDeck();

    const createRes = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(a),
    });
    const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);
    await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(a) },
      body: JSON.stringify({ deck }),
    });
    await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(b) },
      body: JSON.stringify({ deck }),
    });
    await callWorker(`/lobby/${roomCode}/ready`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(a) },
      body: JSON.stringify({}),
    });
    const readyBRes = await callWorker(`/lobby/${roomCode}/ready`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(b) },
      body: JSON.stringify({}),
    });
    const readyB = await jsonBody<LobbyStateResponse>(readyBRes);
    expect(readyB.ticket).toBeTruthy(); // B's own ticket, in B's own response

    // B tries to read A's state/ticket by polling as itself with a
    // `?playerId=` query claiming to be A — must be rejected outright
    // (the query param is no longer trusted for anything).
    const harvestAttempt = await callWorker(
      `/lobby/${roomCode}?playerId=victim-a`,
      { headers: authHeader(b) },
    );
    expect(harvestAttempt.status).toBe(400);

    // Even a straightforward poll AS B never contains A's ticket — only
    // B's own (already delivered above) and sanitized seat metadata.
    const pollBRes = await callWorker(`/lobby/${roomCode}`, {
      headers: authHeader(b),
    });
    const pollB = await jsonBody<LobbyStateResponse>(pollBRes);
    expect(pollB.ticket).not.toBe(undefined);
    // Neither seat in the response ever names a raw playerId at all.
    for (const seat of pollB.seats) {
      expect(seat).not.toHaveProperty("playerId");
    }
  });

  it("identity A's join call can never create or overwrite identity B's seat", async () => {
    const a = await mintIdentityToken("a");
    const b = await mintIdentityToken("b");
    const deck = buildStarterDeck();
    const otherDeck = buildStarterDeck().slice(0, 30);

    const createRes = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(a),
    });
    const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);
    await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(a) },
      body: JSON.stringify({ deck }),
    });
    await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(b) },
      body: JSON.stringify({ deck }),
    });

    // A "joins again" (e.g. a page refresh) with a different deck — this
    // can only ever update A's OWN seat (idempotent re-join), never B's,
    // because the acting identity is fixed by the verified token, not by
    // anything in the request.
    const rejoinA = await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(a) },
      body: JSON.stringify({ deck: otherDeck }),
    });
    const stateAfterRejoin = await jsonBody<LobbyStateResponse>(rejoinA);
    expect(stateAfterRejoin.seats).toHaveLength(2);
    // Ready still succeeds for B with its original deck — proof B's seat
    // was never touched by A's second join.
    const readyB = await callWorker(`/lobby/${roomCode}/ready`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(b) },
      body: JSON.stringify({}),
    });
    expect(readyB.status).toBe(200);
  });

  it("identity A's ready call can never mark identity B ready", async () => {
    const a = await mintIdentityToken("a");
    const b = await mintIdentityToken("b");
    const deck = buildStarterDeck();

    const createRes = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(a),
    });
    const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);
    await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(a) },
      body: JSON.stringify({ deck }),
    });
    await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(b) },
      body: JSON.stringify({ deck }),
    });

    await callWorker(`/lobby/${roomCode}/ready`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(a) },
      body: JSON.stringify({}),
    });

    const pollA = await callWorker(`/lobby/${roomCode}`, {
      headers: authHeader(a),
    });
    const stateAfterAReady = await jsonBody<LobbyStateResponse>(pollA);
    const bSeat = stateAfterAReady.seats.find((s) => !s.you);
    expect(bSeat?.ready).toBe(false);
    expect(stateAfterAReady.status).toBe("ready"); // not "started"
  });
});

describe("WebSocket handshake (findings 2 and 11)", () => {
  it("the 101 upgrade response echoes Sec-WebSocket-Protocol", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { response } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    expect(response.status).toBe(101);
    expect(response.headers.get("Sec-WebSocket-Protocol")).toBe("gom.v1");
  });

  it("an OPTIONS preflight on /lobby returns CORS headers for an allowed origin", async () => {
    const res = await callWorker("/lobby", { method: "OPTIONS" });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "http://localhost:3000",
    );
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
    expect(res.headers.get("Access-Control-Allow-Headers")).toContain(
      "Authorization",
    );
  });

  it("an OPTIONS preflight from a disallowed origin gets no Access-Control-Allow-Origin", async () => {
    const res = await callWorker(
      "/lobby",
      { method: "OPTIONS" },
      { originOverride: "http://evil.example" },
    );
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("rejects a POST /lobby from a disallowed Origin", async () => {
    const p1 = await mintIdentityToken("p1");
    const res = await callWorker(
      "/lobby",
      { method: "POST", headers: authHeader(p1) },
      { originOverride: "http://evil.example" },
    );
    expect(res.status).toBe(403);
  });

  // Finding 11: previously a MISSING Origin was silently allowed even
  // with ALLOWED_ORIGINS configured — only a present-but-disallowed
  // Origin was rejected.
  it("rejects a POST /lobby with no Origin at all (ALLOWED_ORIGINS is configured, ALLOW_NO_ORIGIN is not set)", async () => {
    const p1 = await mintIdentityToken("p1");
    const res = await callWorker(
      "/lobby",
      { method: "POST", headers: authHeader(p1) },
      { originOverride: null },
    );
    expect(res.status).toBe(403);
  });

  it("rejects a match WebSocket upgrade with no Origin at all", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { response, ws } = await openMatchSocket({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
      origin: null,
    });
    expect(response.status).toBe(403);
    expect(ws).toBeNull();
  });

  it("rejects a match WebSocket upgrade from a disallowed Origin", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { response, ws } = await openMatchSocket({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
      origin: "http://evil.example",
    });
    expect(response.status).toBe(403);
    expect(ws).toBeNull();
  });
});

describe("unseeded/bogus match (finding 5)", () => {
  it("404s a WS reconnect attempt against a matchId that was never seeded, without creating any storage", async () => {
    const bogusMatchId = "never-seeded-match-id";
    const identity = await mintIdentityToken("someone");

    const { response, ws } = await openMatchSocket({
      matchId: bogusMatchId,
      identityToken: identity,
      // No ticket -> reconnect path, the one finding 5 flags: previously
      // this instantiated the DO (creating tables) before ever checking
      // whether the match was seeded.
    });
    expect(response.status).toBe(404);
    expect(ws).toBeNull();

    const stub = testEnv.MATCH_ROOM.get(
      testEnv.MATCH_ROOM.idFromName(bogusMatchId),
    );
    const tableNames = await runInDurableObject(
      stub,
      async (_instance, state) => {
        const cursor = state.storage.sql.exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table'",
        );
        return cursor.toArray().map((r) => r.name);
      },
    );
    expect(tableNames).not.toContain("events");
  });
});
