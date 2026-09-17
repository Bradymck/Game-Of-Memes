import type { ServerMessage } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import {
  callWorker,
  nextMessage,
  openMatchSocket,
  setUpReadyMatch,
} from "./helpers";

type EventsMsg = Extract<ServerMessage, { type: "events" }>;
type RejectedMsg = Extract<ServerMessage, { type: "rejected" }>;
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
    const { matchId, ticketP1 } = await setUpReadyMatch();

    const first = await openMatchSocket({
      matchId,
      playerId: "p1",
      kind: "ticket",
      token: ticketP1,
    });
    expect(first.response.status).toBe(101);

    // Re-presenting the SAME single-use ticket must never succeed, even
    // though the ticket's signature/expiry are still individually valid —
    // the DO's own `usedJtis` bookkeeping is what catches this, not
    // `verifyTicket`'s stateless checks.
    const replayHeaders = new Headers({
      Upgrade: "websocket",
      "Sec-WebSocket-Protocol": `gom.v1, ticket.${ticketP1}`,
    });
    const replay = await callWorker(`/match/${matchId}/ws?playerId=p1`, {
      headers: replayHeaders,
    });
    expect(replay.status).not.toBe(101);
    expect(replay.webSocket).toBeNull();
    expect([401, 404, 409]).toContain(replay.status);
  });
});

describe("seat eviction", () => {
  it("a second connection for the same seat evicts the first", async () => {
    const { matchId, ticketP1 } = await setUpReadyMatch();

    const { ws: firstWs } = await openMatchSocket({
      matchId,
      playerId: "p1",
      kind: "ticket",
      token: ticketP1,
    });
    const firstWelcome = await nextMessage<WelcomeMsg>(firstWs);

    const firstClosed = waitForClose(firstWs);

    const { ws: secondWs } = await openMatchSocket({
      matchId,
      playerId: "p1",
      kind: "reconnect",
      token: firstWelcome.reconnectToken,
    });
    await nextMessage<WelcomeMsg>(secondWs);

    const closeEvent = await firstClosed;
    expect(closeEvent.code).toBe(4001);
  });
});

describe("wrong seat", () => {
  it("rejects a command whose playerId doesn't match the connected seat", async () => {
    const { matchId, ticketP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocket({
      matchId,
      playerId: "p1",
      kind: "ticket",
      token: ticketP1,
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

describe("stale clientSeq", () => {
  it("acknowledges a retried clientSeq without re-applying the command", async () => {
    const { matchId, ticketP1, ticketP2 } = await setUpReadyMatch();
    const { ws: wsP1 } = await openMatchSocket({
      matchId,
      playerId: "p1",
      kind: "ticket",
      token: ticketP1,
    });
    const welcomeP1 = await nextMessage<WelcomeMsg>(wsP1);
    const { ws: wsP2 } = await openMatchSocket({
      matchId,
      playerId: "p2",
      kind: "ticket",
      token: ticketP2,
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
    // send must be acked but must NOT re-run `applyCommand` (no duplicate
    // TurnStarted/CardDrawn).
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
    const retryAck = await nextMessage<EventsMsg>(active);
    expect(retryAck.ackClientSeq).toBe(1);
    expect(retryAck.events).toEqual([]);
  }, 20_000);
});
