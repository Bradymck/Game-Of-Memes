import { runInDurableObject } from "cloudflare:test";
import type { ServerMessage } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import {
  nextMessage,
  openMatchSocketOrThrow,
  setUpReadyMatch,
  testEnv,
} from "./helpers";

type WelcomeMsg = Extract<ServerMessage, { type: "welcome" }>;
type EventsMsg = Extract<ServerMessage, { type: "events" }>;

function send(ws: WebSocket, body: unknown): void {
  ws.send(JSON.stringify(body));
}

/** Ground truth read directly from the `MatchRoom`'s own storage — the
 * exact same value `highWaterMark()` computes internally
 * (`nextServerSeq - 1`) — via `runInDurableObject`'s white-box access
 * (the same pattern `__tests__/alarms.test.ts` uses to inspect/mutate
 * `timers` directly). Used to assert the WIRE value against reality
 * instead of a hardcoded event count, which would be fragile to any
 * future change in how many events `createMatch`/a command emits. */
async function readHighWaterMark(matchId: string): Promise<number> {
  const stub = testEnv.MATCH_ROOM.get(testEnv.MATCH_ROOM.idFromName(matchId));
  return runInDurableObject(stub, async (_instance, state) => {
    const nextServerSeq = state.storage.kv.get<number>("nextServerSeq") ?? 0;
    return nextServerSeq - 1;
  });
}

// Residual 6: `welcome`/`events`(`since`)/`resync` used to clamp
// `highWaterMark()`/`toSeq` with `Math.max(0, ...)` before putting it on
// the wire — reintroducing the exact "no events yet" (`-1`) vs. "one
// event at serverSeq 0" ambiguity the codebase otherwise goes out of its
// way to avoid (see `MatchRoom.highWaterMark`'s own doc comment). These
// tests pin the WIRE value to the real, unclamped ground truth in
// storage rather than merely asserting it's non-negative, so a
// reintroduced `Math.max(0, ...)` would only be caught here if the two
// ever disagreed — they never do post-seed (per `highWaterMark`'s own
// comment, `createMatch` always emits at least one event), so what this
// really guards is exact equality with reality, not a specific number.
describe("serverSeq wire contract (residual 6)", () => {
  it("a fresh match's welcome carries the exact real high-water mark, not an off-by-clamp value", async () => {
    const { matchId, ticketP1, identityTokenP1 } = await setUpReadyMatch();
    const { ws } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP1,
      ticketToken: ticketP1,
    });
    const welcome = await nextMessage<WelcomeMsg>(ws);

    const expected = await readHighWaterMark(matchId);
    expect(welcome.serverSeq).toBe(expected);
    // Never actually -1 once seeded (createMatch always emits at least
    // MatchStarted) — but assert it's a real, non-fabricated number
    // rather than just "some number >= 0".
    expect(Number.isInteger(welcome.serverSeq)).toBe(true);
  });

  it("a since request right after one new event returns exactly that event at the exact new serverSeq", async () => {
    const { matchId, ticketP1, identityTokenP1, ticketP2, identityTokenP2 } =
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
    await nextMessage<WelcomeMsg>(wsP2);

    const beforeSeq = welcomeP1.serverSeq;

    // p1 always acts, mulliganing away its ENTIRE hand (`keepInstanceIds:
    // []`) — deliberately NOT "keep everything" (which is a legal but
    // fully silent no-op: nothing in any zone actually changes, so it
    // emits zero events, useless for a test that needs a guaranteed new
    // event to observe). Discarding the whole hand always draws
    // replacements, so this is unconditionally at least one real event
    // regardless of which seat the engine considers "active" during the
    // mulligan phase.
    const actingWs = wsP1;
    const otherWs = wsP2;
    send(actingWs, {
      v: 1,
      clientSeq: 0,
      matchId,
      command: {
        type: "Mulligan",
        playerId: "p1",
        keepInstanceIds: [],
      },
    });
    const broadcast = await nextMessage<EventsMsg>(actingWs);
    expect(broadcast.serverSeq).toBeGreaterThan(beforeSeq);

    // `broadcastEvents` sends this SAME broadcast to BOTH seats (an
    // opponent needs to know a mulligan happened too) — drain `otherWs`'s
    // own copy of it now, or it would sit ahead of the `since` responses
    // queried below and be mistaken for one of them.
    const otherWsOwnCopy = await nextMessage<EventsMsg>(otherWs);
    expect(otherWsOwnCopy.serverSeq).toBe(broadcast.serverSeq);

    const groundTruthAfter = await readHighWaterMark(matchId);
    expect(broadcast.serverSeq).toBe(groundTruthAfter);

    // `since(beforeSeq)` on the OTHER socket (which has now drained its
    // own broadcast copy above) must return exactly the new tail, at
    // exactly the real high-water mark — never clamped.
    send(otherWs, { type: "since", v: 1, lastSeenSeq: beforeSeq });
    const sinceReply = await nextMessage<EventsMsg>(otherWs);
    expect(sinceReply.serverSeq).toBe(groundTruthAfter);
    expect(sinceReply.events.length).toBeGreaterThan(0);

    // Immediately re-asking `since` at the NEW high-water mark (already
    // caught up) must report that exact mark with an EMPTY tail — not a
    // clamped stand-in that could be confused with "one more event at
    // serverSeq 0".
    send(otherWs, { type: "since", v: 1, lastSeenSeq: groundTruthAfter });
    const caughtUp = await nextMessage<EventsMsg>(otherWs);
    expect(caughtUp.serverSeq).toBe(groundTruthAfter);
    expect(caughtUp.events).toEqual([]);
  });
});
