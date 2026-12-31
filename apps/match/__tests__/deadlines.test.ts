import type { ServerMessage } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import { MULLIGAN_TIMEOUT_MS, TURN_TIMEOUT_MS } from "../src/durable/timers";
import {
  nextMessage,
  openMatchSocketOrThrow,
  setUpReadyMatch,
} from "./helpers";

type WelcomeMsg = Extract<ServerMessage, { type: "welcome" }>;
type EventsMsg = Extract<ServerMessage, { type: "events" }>;

function send(ws: WebSocket, body: unknown): void {
  ws.send(JSON.stringify(body));
}

/**
 * Stage 4b1's additive `deadlineAt`/`lastAppliedClientSeq` fields (see
 * `@gom/protocol`'s `serverMessage.ts` doc comments and `apps/match/src/
 * durable/timers.ts::currentPhaseDeadline`) — added so a client can render
 * a turn/mulligan countdown and know the exact next `clientSeq` to send on
 * a fresh connect or reconnect, without either becoming a hidden-info leak
 * or breaking any pre-existing wire-shape test (both fields are optional
 * on the schema; every fixture written before this stage keeps round-
 * tripping exactly as it did — see `packages/protocol/__tests__/
 * serverMessage.test.ts`'s new cases for that half of the coverage).
 */
describe("stage 4b1: deadlineAt + lastAppliedClientSeq", () => {
  it("welcome reports the mulligan deadline and -1 for a seat that has never applied a command", async () => {
    const before = Date.now();
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();

    const { ws: wsP1 } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    const welcome = await nextMessage<WelcomeMsg>(wsP1);

    expect(welcome.view.phase).toBe("mulligan");
    expect(welcome.lastAppliedClientSeq).toBe(-1);
    expect(welcome.deadlineAt).not.toBeNull();
    expect(welcome.deadlineAt!).toBeGreaterThan(before);
    // Phase 2c: the slack here is deliberately generous (was 5s) —
    // bundling `viem` into this worker script measurably raised
    // Miniflare's own dispatch overhead for the handful of real HTTP/WS
    // round trips `setUpReadyMatch` + the socket connect make before
    // this assertion ever runs (verified: this exact test's own gap
    // between `before` and the received `deadlineAt` grew past the old
    // 5s slack the moment `viem` entered the dependency graph, with the
    // underlying deadline-computation logic itself unchanged — this is
    // test-environment wall-clock tolerance, not the actual mulligan
    // timer, which `timers.ts` still computes from its own real
    // `Date.now()` at seed time).
    expect(welcome.deadlineAt!).toBeLessThanOrEqual(
      before + MULLIGAN_TIMEOUT_MS + 20_000,
    );
  });

  it("the turn deadline replaces the mulligan deadline once both seats have mulliganed, and a reconnect's welcome reports the seat's real lastAppliedClientSeq", async () => {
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

    const sockets = { p1: wsP1, p2: wsP2 };
    const hands: Record<string, string[]> = {
      p1: welcomeP1.view.self.hand.map((c) => c.instanceId),
      p2: welcomeP2.view.self.hand.map((c) => c.instanceId),
    };

    send(sockets.p1, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: { type: "Mulligan", playerId: "p1", keepInstanceIds: hands.p1 },
    });
    const p1MulliganAck = await nextMessage<EventsMsg>(sockets.p1);
    // Still mulligan phase (p2 hasn't gone yet) — deadlineAt is still the
    // mulligan-phase one, not null and not yet a turn timeout.
    expect(p1MulliganAck.deadlineAt).not.toBeNull();
    await nextMessage<EventsMsg>(sockets.p2); // broadcast of p1's mulligan

    const beforeSecondMulligan = Date.now();
    send(sockets.p2, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: { type: "Mulligan", playerId: "p2", keepInstanceIds: hands.p2 },
    });
    const p2MulliganAck = await nextMessage<EventsMsg>(sockets.p2);
    // Both seats have now mulliganed — the match moved to `main`, so this
    // broadcast carries the TURN timeout, not the (now-cleared) mulligan
    // deadline.
    expect(p2MulliganAck.deadlineAt).not.toBeNull();
    expect(p2MulliganAck.deadlineAt!).toBeGreaterThan(beforeSecondMulligan);
    expect(p2MulliganAck.deadlineAt!).toBeLessThanOrEqual(
      beforeSecondMulligan + TURN_TIMEOUT_MS + 5_000,
    );

    // p1 disconnects and reconnects (identity token only, no ticket) —
    // its welcome must report `lastAppliedClientSeq: 0` (its mulligan was
    // the one and only command this seat has ever had applied), so a
    // client resuming from a reconnect knows its next command must be
    // `clientSeq: 1`, not guess or replay `0` into a `duplicate`.
    sockets.p1.close(1000, "simulated disconnect");
    const { ws: reconnectedWs } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
    });
    const reconnectWelcome = await nextMessage<WelcomeMsg>(reconnectedWs);
    expect(reconnectWelcome.lastAppliedClientSeq).toBe(0);
    expect(reconnectWelcome.view.phase).toBe("main");
    expect(reconnectWelcome.deadlineAt).not.toBeNull();
  }, 20_000);

  it("deadlineAt is null once the match has ended", async () => {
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

    send(wsP1, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: { type: "Concede", playerId: "p1" },
    });
    const concedeAck = await nextMessage<EventsMsg>(wsP1);
    expect(concedeAck.events.some((e) => e.type === "MatchEnded")).toBe(true);
    expect(concedeAck.deadlineAt).toBeNull();
  });
});
