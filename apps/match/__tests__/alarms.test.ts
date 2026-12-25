import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { ServerMessage } from "@gom/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  nextMessage,
  openMatchSocketOrThrow,
  playToConcede,
  setUpMainPhaseMatch,
  setUpReadyMatch,
  testEnv,
} from "./helpers";

type EventsMsg = Extract<ServerMessage, { type: "events" }>;
type WelcomeMsg = Extract<ServerMessage, { type: "welcome" }>;

function send(ws: WebSocket, body: unknown): void {
  ws.send(JSON.stringify(body));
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

// Finding 8: the alarm-driven half of the flush retry loop was previously
// untested — every persistence test drove `attemptFlush()` directly via
// white-box access. This exercises the REAL dispatch path: `alarm()`
// picking `flushRetry` as the earliest timer (see `timers.ts`'s
// `earliestTimer`) and calling `attemptFlush()` from there, across a
// failing attempt and a later successful one.
describe("flush retry alarm (finding 8)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (testEnv as unknown as Record<string, unknown>).SUPABASE_URL;
    delete (testEnv as unknown as Record<string, unknown>)
      .SUPABASE_SERVICE_ROLE_KEY;
  });

  it("backs off on a failing fetch, then succeeds on a later alarm, without disturbing any other pending timer", async () => {
    const { matchId } = await playToConcede();
    const stub = testEnv.MATCH_ROOM.get(testEnv.MATCH_ROOM.idFromName(matchId));

    // Reset to a clean slate (undo the automatic no-op flush this concede
    // already triggered, per persistence.test.ts's own doc comment on why
    // that happens) and seed an unrelated timer far in the future, so we
    // can prove the flush-retry alarm never perturbs it.
    const distantRoomExpiry = Date.now() + 60 * 60 * 1000;
    await runInDurableObject(stub, async (_instance, state) => {
      const kv = state.storage.kv;
      kv.delete("flushStatus");
      kv.delete("matchEndedAt");
      const timers = kv.get<Record<string, unknown>>("timers")!;
      kv.put("timers", {
        ...timers,
        flushRetryAt: Date.now(),
        roomExpiryAt: distantRoomExpiry,
      });
    });

    let failingCalls = 0;
    const failingFetch = vi.fn(async () => {
      failingCalls += 1;
      return new Response("boom", { status: 500 });
    });
    vi.stubGlobal("fetch", failingFetch);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    // Only the matches insert was attempted before the (500) failure —
    // events/commands/complete never reached.
    expect(failingCalls).toBe(1);

    const afterFailure = await runInDurableObject(
      stub,
      async (_instance, state) => ({
        flushStatus: state.storage.kv.get("flushStatus"),
        timers: state.storage.kv.get<Record<string, unknown>>("timers")!,
      }),
    );
    expect(afterFailure.flushStatus).toEqual({ state: "pending", attempts: 1 });
    expect(afterFailure.timers.flushRetryAt).toBeGreaterThan(Date.now());
    expect(afterFailure.timers.roomExpiryAt).toBe(distantRoomExpiry);

    // Force the retry due "now" and swap in a succeeding fetch.
    vi.unstubAllGlobals();
    let successCalls = 0;
    const succeedingFetch = vi.fn(async () => {
      successCalls += 1;
      return new Response(null, { status: 201 });
    });
    vi.stubGlobal("fetch", succeedingFetch);
    await runInDurableObject(stub, async (_instance, state) => {
      const timers = state.storage.kv.get<Record<string, unknown>>("timers")!;
      state.storage.kv.put("timers", { ...timers, flushRetryAt: Date.now() });
    });

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    // matches, events, commands, complete-PATCH.
    expect(successCalls).toBe(4);

    const afterSuccess = await runInDurableObject(
      stub,
      async (_instance, state) => ({
        flushStatus: state.storage.kv.get("flushStatus"),
        timers: state.storage.kv.get<Record<string, unknown>>("timers")!,
      }),
    );
    expect(afterSuccess.flushStatus).toMatchObject({ state: "succeeded" });
    expect(afterSuccess.timers.flushRetryAt).toBeNull();
    // Still untouched by either flush attempt.
    expect(afterSuccess.timers.roomExpiryAt).toBe(distantRoomExpiry);
  });
});
