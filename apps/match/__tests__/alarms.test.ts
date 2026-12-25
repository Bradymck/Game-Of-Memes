import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { ServerMessage } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import {
  nextMessage,
  openMatchSocketOrThrow,
  setUpReadyMatch,
  testEnv,
} from "./helpers";

type EventsMsg = Extract<ServerMessage, { type: "events" }>;
type WelcomeMsg = Extract<ServerMessage, { type: "welcome" }>;

function send(ws: WebSocket, body: unknown): void {
  ws.send(JSON.stringify(body));
}

/** Sets up a ready match, connects both seats, and mulligans both (keeping
 * every card — zero redraws, fully deterministic) so the match is in
 * `main` phase with a turn timer already scheduled. Returns everything a
 * timer test needs: both sockets, both player ids in turn order, and the
 * `MatchRoom` stub for forcing its alarm via `runDurableObjectAlarm`. */
async function setUpMainPhaseMatch(): Promise<{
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

  send(sockets[firstPlayerId], {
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

  send(sockets[secondPlayerId], {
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

describe("turn timeout alarm", () => {
  it("synthesizes an EndTurn for the active player when the alarm fires", async () => {
    const { sockets, firstPlayerId, secondPlayerId, stub } =
      await setUpMainPhaseMatch();

    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    const msgOnActive = await nextMessage<EventsMsg>(sockets[firstPlayerId]);
    const msgOnOther = await nextMessage<EventsMsg>(sockets[secondPlayerId]);

    // Alarm-synthesized — never acks a client command.
    expect(msgOnActive.ackClientSeq).toBeUndefined();
    expect(msgOnOther.ackClientSeq).toBeUndefined();

    // The turn actually ended: the OTHER player's turn started.
    expect(
      msgOnActive.events.some(
        (e) => e.type === "TurnStarted" && e.playerId === secondPlayerId,
      ),
    ).toBe(true);
  });

  it('three consecutive timeouts for the same player end the match with reason "timeout"', async () => {
    const { matchId, sockets, firstPlayerId, secondPlayerId, stub } =
      await setUpMainPhaseMatch();

    let secondClientSeq = 1; // clientSeq 0 was this seat's mulligan.

    // Strikes 1 and 2: force `firstPlayerId`'s turn to time out, then let
    // `secondPlayerId` act NORMALLY to hand the turn back — a real command
    // from `secondPlayerId` never touches `firstPlayerId`'s own streak, so
    // this is specifically "the same player, 3 turns of THEIRS in a row".
    for (let strike = 1; strike <= 2; strike++) {
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      await nextMessage(sockets[firstPlayerId]);
      await nextMessage(sockets[secondPlayerId]);

      send(sockets[secondPlayerId], {
        v: 1,
        clientSeq: secondClientSeq,
        matchId,
        command: { type: "EndTurn", playerId: secondPlayerId },
      });
      const ack = await nextMessage<EventsMsg>(sockets[secondPlayerId]);
      expect(ack.ackClientSeq).toBe(secondClientSeq);
      await nextMessage(sockets[firstPlayerId]);
      secondClientSeq += 1;
    }

    // Strike 3: this alarm firing both (a) synthesizes the EndTurn, per
    // any other timeout, AND (b) crosses the 3-strike threshold, which
    // triggers a SEPARATE `Concede` broadcast right after it — two
    // distinct messages per socket for this one alarm invocation.
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    const endTurnOnFirst = await nextMessage<EventsMsg>(sockets[firstPlayerId]);
    const endTurnOnSecond = await nextMessage<EventsMsg>(
      sockets[secondPlayerId],
    );
    expect(
      endTurnOnFirst.events.some(
        (e) => e.type === "TurnStarted" && e.playerId === secondPlayerId,
      ),
    ).toBe(true);
    // Same broadcast, same serverSeq — but NOT necessarily byte-identical:
    // a `CardDrawn` for the newly-active `secondPlayerId` is redacted on
    // `firstPlayerId`'s copy (`hidden: true`, no ids) and fully visible on
    // `secondPlayerId`'s own copy, per `projectEvents`'s redaction table.
    expect(endTurnOnSecond.serverSeq).toBe(endTurnOnFirst.serverSeq);
    expect(endTurnOnSecond.events.length).toBe(endTurnOnFirst.events.length);
    const drawOnFirst = endTurnOnFirst.events.find(
      (e) => e.type === "CardDrawn" && e.playerId === secondPlayerId,
    );
    if (drawOnFirst) {
      expect(drawOnFirst).toMatchObject({ hidden: true });
      const drawOnSecond = endTurnOnSecond.events.find(
        (e) => e.type === "CardDrawn" && e.playerId === secondPlayerId,
      );
      expect(drawOnSecond).toHaveProperty("instanceId");
    }

    const matchEndOnFirst = await nextMessage<EventsMsg>(
      sockets[firstPlayerId],
    );
    const matchEndOnSecond = await nextMessage<EventsMsg>(
      sockets[secondPlayerId],
    );

    const endedEvent = matchEndOnFirst.events.find(
      (e) => e.type === "MatchEnded",
    );
    expect(endedEvent).toMatchObject({
      type: "MatchEnded",
      reason: "timeout",
      winnerId: secondPlayerId,
    });
    expect(matchEndOnSecond).toEqual(matchEndOnFirst);
  });
});

describe("disconnect grace alarm", () => {
  it("concedes the disconnected seat once its grace period's alarm fires", async () => {
    const { sockets, firstPlayerId, secondPlayerId, stub } =
      await setUpMainPhaseMatch();

    // Disconnect `secondPlayerId` (whoever it is) — starts a 60s grace
    // timer, which is sooner than the freshly-reset 75s turn timer, so
    // it's the earliest deadline and the one the next alarm firing
    // resolves. `.close()` on the client end is asynchronous server-side
    // (the DO's own `webSocketClose` handler, which is what actually
    // schedules the disconnect-grace timer, runs on its own turn of the
    // event loop) — yield once before forcing the alarm so this doesn't
    // race ahead of that handler and catch the turn-timeout timer still
    // as the earliest deadline instead (an occasionally-flaky ordering,
    // not a MatchRoom bug).
    sockets[secondPlayerId].close(1000, "simulated disconnect");
    await new Promise((resolve) => setTimeout(resolve, 10));

    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    const msg = await nextMessage<EventsMsg>(sockets[firstPlayerId]);
    const endedEvent = msg.events.find((e) => e.type === "MatchEnded");
    expect(endedEvent).toMatchObject({
      type: "MatchEnded",
      reason: "concede",
      winnerId: firstPlayerId,
    });
  });
});

// Finding 10: a room that expires ends in a no-fault DRAW (`Abort`,
// `winnerId: null`), never a `Concede` blaming whoever happened to be
// active. `ROOM_EXPIRY_MS` is 2 hours — far too long to wait for real —
// so this test reaches directly into the DO's own storage (via
// `runInDurableObject`) to make the room-expiry deadline the SOONEST
// pending one before forcing the alarm, exactly the kind of white-box
// setup `runInDurableObject` exists for.
describe("room expiry alarm (finding 10)", () => {
  it('ends the match with reason "aborted" and no winner, regardless of whose turn it is', async () => {
    const { sockets, firstPlayerId, secondPlayerId, stub } =
      await setUpMainPhaseMatch();
    void secondPlayerId;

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

    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    const msg = await nextMessage<EventsMsg>(sockets[firstPlayerId]);
    const endedEvent = msg.events.find((e) => e.type === "MatchEnded");
    expect(endedEvent).toMatchObject({
      type: "MatchEnded",
      reason: "aborted",
      winnerId: null,
    });
  });
});

// Finding 8: the mulligan phase previously had no timer at all.
describe("mulligan timeout alarm (finding 8)", () => {
  it("auto-mulligans (keep everything) for every seat that hasn't mulliganed yet, advancing straight to the main phase", async () => {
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

    // Neither seat has mulliganed. The deadline was already scheduled at
    // seed time (`handleSeed`) — force it to fire now rather than waiting
    // the real 45s.
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    const msgOnP1 = await nextMessage<EventsMsg>(wsP1);
    const msgOnP2 = await nextMessage<EventsMsg>(wsP2);
    expect(msgOnP1.serverSeq).toBe(msgOnP2.serverSeq);
    // Both players' auto-mulligans resolved in one pass, landing the
    // match straight in the main phase.
    expect(msgOnP1.events.some((e) => e.type === "TurnStarted")).toBe(true);
  });
});
