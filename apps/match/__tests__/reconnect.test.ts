import { runInDurableObject } from "cloudflare:test";
import { createRegistry, STARTER_SET } from "@gom/content";
import { view as engineView, type MatchState } from "@gom/engine";
import type { ServerMessage } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import {
  nextMessage,
  openMatchSocket,
  openMatchSocketOrThrow,
  setUpReadyMatch,
  testEnv,
} from "./helpers";

type EventsMsg = Extract<ServerMessage, { type: "events" }>;
type WelcomeMsg = Extract<ServerMessage, { type: "welcome" }>;
type ResyncMsg = Extract<ServerMessage, { type: "resync" }>;

function send(ws: WebSocket, body: unknown): void {
  ws.send(JSON.stringify(body));
}

async function getAuthoritativeView(matchId: string, playerId: string) {
  const stub = testEnv.MATCH_ROOM.get(testEnv.MATCH_ROOM.idFromName(matchId));
  const registry = createRegistry(STARTER_SET);
  return runInDurableObject(stub, async (_instance, state) => {
    const matchState = state.storage.kv.get<MatchState>("matchState")!;
    return engineView(matchState, playerId, { content: registry });
  });
}

describe("reconnect", () => {
  it("delivers exactly the missed event tail, then a resync equal to the engine's own view", async () => {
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
    const activeId = firstPlayerId;
    const disconnectedId = activeId === "p1" ? "p2" : "p1";
    const sockets = { p1: wsP1, p2: wsP2 };
    const identityTokens = { p1: identityTokenP1, p2: identityTokenP2 };
    const p1Hand = welcomeP1.view.self.hand.map((c) => c.instanceId);
    const p2Hand = welcomeP2.view.self.hand.map((c) => c.instanceId);
    const hands: Record<string, string[]> = { p1: p1Hand, p2: p2Hand };

    // Both mulligan (keep everything — deterministic, zero redraws).
    send(sockets[activeId as "p1" | "p2"], {
      v: 1,
      clientSeq: 0,
      matchId,
      command: {
        type: "Mulligan",
        playerId: activeId,
        keepInstanceIds: hands[activeId]!,
      },
    });
    await nextMessage(sockets[activeId as "p1" | "p2"]); // own ack
    await nextMessage(sockets[disconnectedId as "p1" | "p2"]); // broadcast

    send(sockets[disconnectedId as "p1" | "p2"], {
      v: 1,
      clientSeq: 0,
      matchId,
      command: {
        type: "Mulligan",
        playerId: disconnectedId,
        keepInstanceIds: hands[disconnectedId]!,
      },
    });
    const disconnectedMulliganAck = await nextMessage<EventsMsg>(
      sockets[disconnectedId as "p1" | "p2"],
    );
    const activeSeesMainPhase = await nextMessage<EventsMsg>(
      sockets[activeId as "p1" | "p2"],
    );

    // This is the LAST thing the soon-to-be-disconnected seat sees before
    // going dark — its own `lastSeenSeq` for the reconnect tail request.
    const lastSeenSeq = disconnectedMulliganAck.serverSeq;
    expect(activeSeesMainPhase.serverSeq).toBeGreaterThanOrEqual(lastSeenSeq);

    // The disconnected seat's socket closes (simulating a dropped
    // connection, e.g. a tab going into the background / a network blip).
    sockets[disconnectedId as "p1" | "p2"].close(1000, "simulated disconnect");

    // While it's gone, the still-connected (active) seat keeps playing —
    // this EndTurn is what the disconnected seat will have missed.
    let activeSeq = 1; // clientSeq 0 was the mulligan above.
    send(sockets[activeId as "p1" | "p2"], {
      v: 1,
      clientSeq: activeSeq,
      matchId,
      command: { type: "EndTurn", playerId: activeId },
    });
    const endTurnAck = await nextMessage<EventsMsg>(
      sockets[activeId as "p1" | "p2"],
    );
    expect(endTurnAck.ackClientSeq).toBe(activeSeq);
    activeSeq += 1;
    // No one is listening on the disconnected seat's (closed) socket — the
    // broadcast to it is a silent no-op, which is exactly the point.

    const missedServerSeq = endTurnAck.serverSeq;
    expect(missedServerSeq).toBeGreaterThan(lastSeenSeq);

    // --- Reconnect: identity token only, NO ticket (finding 3 — tickets
    // are single-use and already consumed; a reconnect re-presents the
    // SAME identity token used for the original connect, never a
    // separate rotating token). ---
    const { ws: reconnectedWs } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokens[disconnectedId as "p1" | "p2"],
    });
    const reconnectWelcome = await nextMessage<WelcomeMsg>(reconnectedWs);
    expect(reconnectWelcome.type).toBe("welcome");
    expect(reconnectWelcome.serverSeq).toBeGreaterThanOrEqual(missedServerSeq);

    // --- "since": ask for exactly the tail after `lastSeenSeq`. ---
    send(reconnectedWs, { type: "since", v: 1, lastSeenSeq });
    const tail = await nextMessage<EventsMsg>(reconnectedWs);
    expect(tail.type).toBe("events");
    expect(tail.serverSeq).toBe(missedServerSeq);

    // No dupes/gaps: the tail contains exactly one TurnStarted for the
    // reconnecting player and (if the deck wasn't empty) exactly one
    // CardDrawn for them, each appearing exactly once.
    const turnStartedCount = tail.events.filter(
      (e) => e.type === "TurnStarted" && e.playerId === disconnectedId,
    ).length;
    expect(turnStartedCount).toBe(1);
    const drawEvents = tail.events.filter(
      (e) => e.type === "CardDrawn" && e.playerId === disconnectedId,
    );
    expect(drawEvents.length).toBeLessThanOrEqual(1);
    if (drawEvents.length === 1) {
      // It's THEIR OWN draw, delivered to THEM — never redacted.
      expect(drawEvents[0]).toHaveProperty("instanceId");
    }

    // Asking again with the SAME `lastSeenSeq` must return the identical
    // tail (idempotent re-request), never duplicated further.
    send(reconnectedWs, { type: "since", v: 1, lastSeenSeq });
    const tailAgain = await nextMessage<EventsMsg>(reconnectedWs);
    expect(tailAgain.events).toEqual(tail.events);

    // --- resync: the delivered view must equal what the engine itself
    // would compute for this player right now — not a re-derivation. ---
    send(reconnectedWs, { type: "resync", v: 1 });
    const resync = await nextMessage<ResyncMsg>(reconnectedWs);
    expect(resync.type).toBe("resync");

    const authoritative = await getAuthoritativeView(matchId, disconnectedId);
    expect(resync.view).toEqual(authoritative);
  }, 20_000);

  it("rejects a reconnect attempt for a seat that has never connected (no ticket redeemed yet)", async () => {
    const { matchId, identityTokenP1 } = await setUpReadyMatch();

    // p1 never opened a ticket-based connection at all — a "reconnect"
    // (no ticket) has nothing to reconnect to.
    const { response, ws } = await openMatchSocket({
      matchId,
      identityToken: identityTokenP1,
    });
    expect(response.status).toBe(401);
    expect(ws).toBeNull();
  });
});
