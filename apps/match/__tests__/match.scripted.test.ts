import { describe, expect, it } from "vitest";
import type { PlayerView } from "@gom/engine";
import type { ServerMessage } from "@gom/protocol";
import {
  nextMessage,
  openMatchSocketOrThrow,
  setUpReadyMatch,
} from "./helpers";

type EventsMsg = Extract<ServerMessage, { type: "events" }>;
type WelcomeMsg = Extract<ServerMessage, { type: "welcome" }>;
type ResyncMsg = Extract<ServerMessage, { type: "resync" }>;

function send(ws: WebSocket, body: unknown): void {
  ws.send(JSON.stringify(body));
}

function sendCommand(
  ws: WebSocket,
  matchId: string,
  clientSeq: number,
  command: unknown,
): void {
  send(ws, { v: 1, clientSeq, matchId, command });
}

/** Fails loudly if any of `forbiddenIds` (secret instance ids belonging to
 * the OTHER seat) appears anywhere in a message this socket received —
 * the direct wire-level check that `projectEvents`/`view` hidden-info
 * redaction actually held for every frame, not just the shapes the engine
 * unit tests already cover in isolation. */
function assertNoLeak(
  message: unknown,
  forbiddenIds: ReadonlySet<string>,
): void {
  const json = JSON.stringify(message);
  for (const id of forbiddenIds) {
    expect(json.includes(id)).toBe(false);
  }
}

describe("scripted two-client match", () => {
  it("plays mulligan + several turns with correct per-seat projection and sequencing", async () => {
    const { matchId, ticketP1, ticketP2, identityTokenP1, identityTokenP2 } =
      await setUpReadyMatch();

    const { ws: wsP1 } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    const welcomeP1 = await nextMessage<WelcomeMsg>(wsP1);
    expect(welcomeP1.type).toBe("welcome");
    expect(welcomeP1.view.phase).toBe("mulligan");
    expect(welcomeP1.view.self.hasMulliganed).toBe(false);
    expect(welcomeP1.view.opponent).not.toHaveProperty("hand");
    expect(welcomeP1.view.opponent).not.toHaveProperty("deck");

    const { ws: wsP2 } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP2,
      ticketToken: ticketP2,
    });
    const welcomeP2 = await nextMessage<WelcomeMsg>(wsP2);
    expect(welcomeP2.type).toBe("welcome");
    expect(welcomeP2.view.phase).toBe("mulligan");

    // Coin flip already happened in `createMatch`, before either mulligan —
    // both seats' views agree on who is first.
    const firstPlayerId = welcomeP1.view.activePlayerId;
    expect(welcomeP2.view.activePlayerId).toBe(firstPlayerId);

    const p1HiddenIds = new Set(
      welcomeP1.view.self.hand.map((c) => c.instanceId),
    );
    const p2HiddenIds = new Set(
      welcomeP2.view.self.hand.map((c) => c.instanceId),
    );
    // p1's own welcome must never leak p2's hand, and vice versa.
    assertNoLeak(welcomeP1, p2HiddenIds);
    assertNoLeak(welcomeP2, p1HiddenIds);

    let p1Seq = 0;
    let p2Seq = 0;
    let lastServerSeq = -1;

    function checkMonotonic(msg: ServerMessage & { serverSeq: number }): void {
      expect(msg.serverSeq).toBeGreaterThanOrEqual(lastServerSeq);
      lastServerSeq = msg.serverSeq;
    }

    // --- Mulligan: both seats keep their full hand (zero redraws, fully
    // deterministic — no RNG-dependent card identities to track). ---
    sendCommand(wsP1, matchId, p1Seq, {
      type: "Mulligan",
      playerId: "p1",
      keepInstanceIds: [...p1HiddenIds],
    });
    const p1MulliganAck = await nextMessage<EventsMsg>(wsP1);
    expect(p1MulliganAck.type).toBe("events");
    expect(p1MulliganAck.ackClientSeq).toBe(p1Seq);
    checkMonotonic(p1MulliganAck);
    assertNoLeak(p1MulliganAck, p2HiddenIds);
    p1Seq += 1;

    // p1's mulligan is also broadcast to p2 (unacked, from p2's POV).
    const p2SeesP1Mulligan = await nextMessage<EventsMsg>(wsP2);
    expect(p2SeesP1Mulligan.ackClientSeq).toBeUndefined();
    assertNoLeak(p2SeesP1Mulligan, p1HiddenIds);

    sendCommand(wsP2, matchId, p2Seq, {
      type: "Mulligan",
      playerId: "p2",
      keepInstanceIds: [...p2HiddenIds],
    });
    const p2MulliganAck = await nextMessage<EventsMsg>(wsP2);
    expect(p2MulliganAck.ackClientSeq).toBe(p2Seq);
    checkMonotonic(p2MulliganAck);
    // Both players had zero redraws, so `allMulliganed` flips to true right
    // here — this same broadcast carries `beginMainPhase`'s `TurnStarted`.
    expect(p2MulliganAck.events.some((e) => e.type === "TurnStarted")).toBe(
      true,
    );
    assertNoLeak(p2MulliganAck, p1HiddenIds);
    p2Seq += 1;

    const p1SeesMainPhaseStart = await nextMessage<EventsMsg>(wsP1);
    expect(p1SeesMainPhaseStart.ackClientSeq).toBeUndefined();
    expect(
      p1SeesMainPhaseStart.events.some((e) => e.type === "TurnStarted"),
    ).toBe(true);
    checkMonotonic(p1SeesMainPhaseStart);
    assertNoLeak(p1SeesMainPhaseStart, p2HiddenIds);

    // --- Several turns: alternate EndTurn (optionally playing one legal,
    // untargeted, affordable card first) for both seats, driven entirely
    // off each seat's own `PlayerView` flags — never a re-derivation of
    // engine legality. ---
    const sockets: Record<
      string,
      { ws: WebSocket; seq: () => number; bump: () => number }
    > = {
      p1: {
        ws: wsP1,
        seq: () => p1Seq,
        bump: () => (p1Seq += 1) - 1,
      },
      p2: {
        ws: wsP2,
        seq: () => p2Seq,
        bump: () => (p2Seq += 1) - 1,
      },
    };
    const otherOf: Record<string, string> = { p1: "p2", p2: "p1" };
    const hiddenIdsOf: Record<string, Set<string>> = {
      p1: p1HiddenIds,
      p2: p2HiddenIds,
    };

    async function resyncView(playerId: string): Promise<PlayerView> {
      const { ws } = sockets[playerId]!;
      send(ws, { type: "resync", v: 1 });
      const msg = await nextMessage<ResyncMsg>(ws);
      expect(msg.type).toBe("resync");
      checkMonotonic(msg);
      assertNoLeak(msg, hiddenIdsOf[otherOf[playerId]!]!);
      return msg.view;
    }

    let activePlayerId = firstPlayerId;
    const TURNS_TO_PLAY = 4;

    for (let turn = 0; turn < TURNS_TO_PLAY; turn++) {
      const opponentId = otherOf[activePlayerId]!;
      const active = sockets[activePlayerId]!;
      const view = await resyncView(activePlayerId);

      const playable = view.self.hand.find(
        (c) => c.canPlay && !c.requiresTarget,
      );
      if (playable) {
        // Playing a card legitimately reveals its instance id to the
        // opponent from this point on (`CardPlayed`/`MinionSummoned` are
        // PUBLIC events, per `projectEvents`'s own redaction table) —
        // remove it from the "must never leak" set BEFORE sending the
        // command, or the leak check below would flag the game's own
        // correct, non-hidden reveal as if it were a redaction failure.
        hiddenIdsOf[activePlayerId]!.delete(playable.instanceId);
        const seq = active.bump();
        sendCommand(active.ws, matchId, seq, {
          type: "PlayCard",
          playerId: activePlayerId,
          instanceId: playable.instanceId,
        });
        const ack = await nextMessage<EventsMsg>(active.ws);
        expect(ack.ackClientSeq).toBe(seq);
        checkMonotonic(ack);
        assertNoLeak(ack, hiddenIdsOf[opponentId]!);

        const opponentSees = await nextMessage<EventsMsg>(
          sockets[opponentId]!.ws,
        );
        expect(opponentSees.ackClientSeq).toBeUndefined();
        checkMonotonic(opponentSees);
        assertNoLeak(opponentSees, hiddenIdsOf[activePlayerId]!);
      }

      const endSeq = active.bump();
      sendCommand(active.ws, matchId, endSeq, {
        type: "EndTurn",
        playerId: activePlayerId,
      });
      const endAck = await nextMessage<EventsMsg>(active.ws);
      expect(endAck.ackClientSeq).toBe(endSeq);
      checkMonotonic(endAck);
      assertNoLeak(endAck, hiddenIdsOf[opponentId]!);
      // Every EndTurn hands a fresh CardDrawn to whoever's turn is
      // STARTING (`opponentId`) — from the seat that just ended its own
      // turn, that draw must arrive fully redacted.
      const drawEvent = endAck.events.find(
        (e) => e.type === "CardDrawn" && e.playerId === opponentId,
      );
      if (drawEvent) {
        expect(drawEvent).toMatchObject({ hidden: true });
        expect(drawEvent).not.toHaveProperty("instanceId");
        expect(drawEvent).not.toHaveProperty("definitionId");
      }

      const opponentSeesEnd = await nextMessage<EventsMsg>(
        sockets[opponentId]!.ws,
      );
      expect(opponentSeesEnd.ackClientSeq).toBeUndefined();
      checkMonotonic(opponentSeesEnd);
      assertNoLeak(opponentSeesEnd, hiddenIdsOf[activePlayerId]!);
      // From the NEW active player's own socket, their own draw (if any)
      // must be fully visible (not redacted) — it's their own card.
      const ownDraw = opponentSeesEnd.events.find(
        (e) => e.type === "CardDrawn" && e.playerId === opponentId,
      );
      if (ownDraw) {
        expect(ownDraw).toMatchObject({ playerId: opponentId });
        expect(ownDraw).toHaveProperty("instanceId");
      }

      activePlayerId = opponentId;
    }

    expect(lastServerSeq).toBeGreaterThan(0);
  }, 20_000);
});
