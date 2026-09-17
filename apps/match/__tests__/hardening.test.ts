import type { ServerMessage } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import {
  authHeader,
  callWorker,
  jsonBody,
  mintIdentityToken,
  nextMessage,
  openMatchSocketOrThrow,
  setUpReadyMatch,
  testEnv,
} from "./helpers";
import type { CreateLobbyResponse } from "@gom/protocol";

type WelcomeMsg = Extract<ServerMessage, { type: "welcome" }>;
type EventsMsg = Extract<ServerMessage, { type: "events" }>;
type RejectedMsg = Extract<ServerMessage, { type: "rejected" }>;
type ErrorMsg = Extract<ServerMessage, { type: "error" }>;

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

// Finding 9: the authoritative RateLimiter Durable Object, tested directly
// (not only through the lobby routes it backs, which `security.test.ts`
// deliberately keeps rate-limit-free via per-call synthetic IPs so those
// tests aren't coupled to exact capacity numbers).
describe("RateLimiter Durable Object (finding 9)", () => {
  it("allows up to capacity, then rejects further consumes for the same key", async () => {
    const key = `hardening-test-${crypto.randomUUID()}`;
    const stub = testEnv.RATE_LIMITER.get(testEnv.RATE_LIMITER.idFromName(key));
    const capacity = 3;
    const consume = () =>
      stub
        .fetch(
          `http://rate-limiter/consume?capacity=${capacity}&refillPerSecond=0.001`,
          { method: "POST" },
        )
        .then((res) => res.json() as Promise<{ allowed: boolean }>);

    for (let i = 0; i < capacity; i++) {
      expect((await consume()).allowed).toBe(true);
    }
    expect((await consume()).allowed).toBe(false);
  });

  it("is keyed independently per idFromName key (finding 9: authoritative, not shared across unrelated callers)", async () => {
    const keyA = `hardening-a-${crypto.randomUUID()}`;
    const keyB = `hardening-b-${crypto.randomUUID()}`;
    const stubA = testEnv.RATE_LIMITER.get(
      testEnv.RATE_LIMITER.idFromName(keyA),
    );
    const stubB = testEnv.RATE_LIMITER.get(
      testEnv.RATE_LIMITER.idFromName(keyB),
    );
    const consume = (stub: DurableObjectStub) =>
      stub
        .fetch("http://rate-limiter/consume?capacity=1&refillPerSecond=0.001", {
          method: "POST",
        })
        .then((res) => res.json() as Promise<{ allowed: boolean }>);

    expect((await consume(stubA)).allowed).toBe(true);
    expect((await consume(stubA)).allowed).toBe(false); // A now exhausted
    expect((await consume(stubB)).allowed).toBe(true); // B is untouched
  });

  it("actually gates GET /lobby/:code end-to-end once a shared caller's budget is exhausted", async () => {
    const p1 = await mintIdentityToken(`ratelimit-${crypto.randomUUID()}`);
    const ip = `hardening-shared-ip-${crypto.randomUUID()}`;
    const createRes = await callWorker(
      "/lobby",
      { method: "POST", headers: authHeader(p1) },
      { ip },
    );
    const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);

    let sawRateLimited = false;
    for (let i = 0; i < 40; i++) {
      const res = await callWorker(
        `/lobby/${roomCode}`,
        { headers: authHeader(p1) },
        { ip },
      );
      if (res.status === 429) {
        sawRateLimited = true;
        break;
      }
    }
    expect(sawRateLimited).toBe(true);
  }, 15_000);
});

// Finding 6: per-seat message rate limit + 16 KB frame cap + close (4008)
// on repeated abuse. Cache-the-ContentRegistry is a structural change with
// no independent externally-observable behavior beyond "the server still
// works correctly under load", already exercised by these same tests.
describe("per-seat WebSocket message limits (finding 6)", () => {
  it("responds with an error and does not crash on a single oversized frame", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    ws.send("x".repeat(17 * 1024));
    const msg = await nextMessage<ErrorMsg>(ws);
    expect(msg.type).toBe("error");
    expect(msg.message).toContain("byte limit");
  });

  it("closes the socket with 4008 after repeated oversized frames", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    const closed = waitForClose(ws);
    const oversized = "x".repeat(17 * 1024);
    for (let i = 0; i < 8; i++) {
      try {
        ws.send(oversized);
      } catch {
        break;
      }
    }
    const closeEvent = await closed;
    expect(closeEvent.code).toBe(4008);
  }, 10_000);

  it("rejects a well-formed command with RATE_LIMITED once the per-seat message budget is exhausted", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    // The rate limiter's capacity is 10 — send exactly 2 past it (12
    // total) so at least one RATE_LIMITED rejection is guaranteed without
    // crossing the SEPARATE abuse-strike close threshold (5), which is
    // covered by its own dedicated test below. The command's own legality
    // doesn't matter here (a second, redundant Mulligan is harmless
    // either way) — the rate-limit check runs before `applyCommand`
    // regardless.
    const codes: string[] = [];
    for (let i = 0; i < 12; i++) {
      send(ws, {
        v: 1,
        clientSeq: 0,
        matchId,
        command: { type: "Mulligan", playerId: "p1", keepInstanceIds: [] },
      });
      const reply = await nextMessage<RejectedMsg | EventsMsg>(ws, 3_000);
      if (reply.type === "rejected") codes.push(reply.code);
    }
    expect(codes).toContain("RATE_LIMITED");
  }, 15_000);

  it("closes the socket with 4008 after repeated rate-limit violations", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    const closed = waitForClose(ws);
    // Fire well past both the rate-limit capacity and the abuse-strike
    // threshold WITHOUT waiting for replies in between — a slow/broken or
    // hostile client hammering the socket, exactly the scenario this cap
    // defends against.
    for (let i = 0; i < 40; i++) {
      try {
        send(ws, {
          v: 1,
          clientSeq: 0,
          matchId,
          command: { type: "Mulligan", playerId: "p1", keepInstanceIds: [] },
        });
      } catch {
        break;
      }
    }
    const closeEvent = await closed;
    expect(closeEvent.code).toBe(4008);
  }, 15_000);
});

// Finding 13: exact `since` semantics — `-1` ("seen nothing yet") must
// return the FULL tail starting at serverSeq 0, not skip it.
describe("since semantics (finding 13)", () => {
  it("lastSeenSeq: -1 returns the tail starting from serverSeq 0 (MatchStarted included)", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    send(ws, { type: "since", v: 1, lastSeenSeq: -1 });
    const tail = await nextMessage<EventsMsg>(ws);
    expect(tail.events.some((e) => e.type === "MatchStarted")).toBe(true);
    expect(tail.serverSeq).toBeGreaterThanOrEqual(0);
  });

  it("lastSeenSeq: 0 excludes serverSeq 0 itself but includes everything after", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    await nextMessage<WelcomeMsg>(ws);

    // One more event beyond the initial seed batch (`MatchStarted` +
    // mulligan-phase setup) — a Concede, cheap and always legal.
    send(ws, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: { type: "Concede", playerId: "p1" },
    });
    const ack = await nextMessage<EventsMsg>(ws);
    const concedeSeq = ack.serverSeq;

    send(ws, { type: "since", v: 1, lastSeenSeq: 0 });
    const tail = await nextMessage<EventsMsg>(ws);
    expect(tail.events.some((e) => e.type === "MatchStarted")).toBe(false);
    expect(tail.serverSeq).toBe(concedeSeq);
    expect(
      tail.events.some(
        (e) => e.type === "MatchEnded" && e.reason === "concede",
      ),
    ).toBe(true);
  });
});
