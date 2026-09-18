import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { CreateLobbyResponse, LobbyStateResponse } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import {
  authHeader,
  buildStarterDeck,
  callWorker,
  jsonBody,
  mintIdentityToken,
  testEnv,
} from "./helpers";

const STARTER_DECK = buildStarterDeck();

async function createLobby(
  identityToken: string,
): Promise<CreateLobbyResponse> {
  const res = await callWorker("/lobby", {
    method: "POST",
    headers: authHeader(identityToken),
  });
  expect(res.status).toBe(201);
  return jsonBody<CreateLobbyResponse>(res);
}

async function join(
  roomCode: string,
  identityToken: string,
): Promise<Response> {
  return callWorker(`/lobby/${roomCode}/join`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...authHeader(identityToken),
    },
    body: JSON.stringify({ deck: STARTER_DECK }),
  });
}

async function ready(
  roomCode: string,
  identityToken: string,
): Promise<Response> {
  return callWorker(`/lobby/${roomCode}/ready`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...authHeader(identityToken),
    },
    body: JSON.stringify({}),
  });
}

describe("lobby HTTP API", () => {
  it("creates a room with a 6-character code", async () => {
    const p1 = await mintIdentityToken("p1");
    const { roomCode, lobbyId } = await createLobby(p1);
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(lobbyId).toBe(roomCode);
  });

  it("full flow: create -> join p1 -> join p2 -> both ready -> tickets issued", async () => {
    const p1 = await mintIdentityToken("p1");
    const p2 = await mintIdentityToken("p2");
    const { roomCode } = await createLobby(p1);

    const joinP1 = await join(roomCode, p1);
    expect(joinP1.status).toBe(201);
    const stateAfterP1 = await jsonBody<LobbyStateResponse>(joinP1);
    expect(stateAfterP1.status).toBe("waiting");
    expect(stateAfterP1.seats).toHaveLength(1);
    // Finding 1/15: the wire never carries a raw playerId — only a seat
    // label plus a "you" marker relative to the caller's own identity.
    expect(stateAfterP1.seats[0]).toEqual({
      seat: "p1",
      ready: false,
      hasTicket: false,
      you: true,
    });

    const joinP2 = await join(roomCode, p2);
    expect(joinP2.status).toBe(201);
    const stateAfterP2 = await jsonBody<LobbyStateResponse>(joinP2);
    expect(stateAfterP2.status).toBe("connected");
    expect(stateAfterP2.seats).toHaveLength(2);
    // From p2's own perspective, ITS seat (the second one) is "you".
    expect(stateAfterP2.seats.find((s) => s.you)?.seat).toBe("p2");

    const readyP1 = await ready(roomCode, p1);
    expect(readyP1.status).toBe(200);
    const stateReadyP1 = await jsonBody<LobbyStateResponse>(readyP1);
    expect(stateReadyP1.status).toBe("ready");
    expect(stateReadyP1.ticket).toBeUndefined();

    const readyP2 = await ready(roomCode, p2);
    expect(readyP2.status).toBe(200);
    const stateReadyP2 = await jsonBody<LobbyStateResponse>(readyP2);
    expect(stateReadyP2.status).toBe("started");
    expect(stateReadyP2.matchId).toBeTruthy();
    // p2's own `ready` call completed the pair, so p2 gets its ticket
    // synchronously in this same response.
    expect(stateReadyP2.ticket).toBeTruthy();

    // p1 already returned before the match existed — its own next poll
    // (GET /lobby/:code, authenticated as p1) is how it learns the match
    // started and receives ITS ticket.
    const pollP1 = await callWorker(`/lobby/${roomCode}`, {
      headers: authHeader(p1),
    });
    expect(pollP1.status).toBe(200);
    const polledStateP1 = await jsonBody<LobbyStateResponse>(pollP1);
    expect(polledStateP1.status).toBe("started");
    expect(polledStateP1.matchId).toBe(stateReadyP2.matchId);
    expect(polledStateP1.ticket).toBeTruthy();
    expect(polledStateP1.ticket).not.toBe(stateReadyP2.ticket);
  });

  it("rejects a third distinct player once the room is full", async () => {
    const p1 = await mintIdentityToken("p1");
    const p2 = await mintIdentityToken("p2");
    const p3 = await mintIdentityToken("p3");
    const { roomCode } = await createLobby(p1);
    await join(roomCode, p1);
    await join(roomCode, p2);

    const thirdJoin = await join(roomCode, p3);
    expect(thirdJoin.status).toBe(409);
  });

  it("is idempotent: the same identity re-joining just updates its deck", async () => {
    const p1 = await mintIdentityToken("p1");
    const { roomCode } = await createLobby(p1);
    const first = await join(roomCode, p1);
    expect(first.status).toBe(201);

    const second = await join(roomCode, p1);
    expect(second.status).toBe(200);
    const state = await jsonBody<LobbyStateResponse>(second);
    expect(state.seats).toHaveLength(1);
    expect(state.seats[0]).toMatchObject({ seat: "p1", you: true });
  });

  it("returns 404 for an unknown room code", async () => {
    const p1 = await mintIdentityToken("p1");
    const res = await callWorker("/lobby/ZZZZZZ/join", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(p1) },
      body: JSON.stringify({ deck: STARTER_DECK }),
    });
    expect(res.status).toBe(404);
  });

  // Finding 7: unbounded deck at join. `.max()` on the wire schema rejects
  // an oversized deck before it ever reaches the Lobby DO.
  it("rejects an oversized deck at join with a 400 (schema) rather than accepting it", async () => {
    const p1 = await mintIdentityToken("p1");
    const { roomCode } = await createLobby(p1);
    const res = await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(p1) },
      body: JSON.stringify({ deck: Array(31).fill(STARTER_DECK[0]) }),
    });
    expect(res.status).toBe(400);
  });

  // Finding 7: even a schema-legal-shaped but invalid deck (e.g. unknown
  // definition ids) is rejected at JOIN time now, not only at ready.
  it("rejects an invalid deck at join (validateDeck runs at join, not only at ready)", async () => {
    const p1 = await mintIdentityToken("p1");
    const { roomCode } = await createLobby(p1);
    const res = await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader(p1) },
      body: JSON.stringify({ deck: Array(30).fill("not-a-real-card") }),
    });
    expect(res.status).toBe(422);
  });

  // Residual 1: `handleReady` has no status guard on unpatched code — a
  // second `ready` call after the match has already started re-runs the
  // ENTIRE start path (both seats' `ready` flags are still `true`),
  // minting a fresh `matchId`/tickets and silently abandoning the
  // MatchRoom the first call already seeded.
  describe("residual 1: ready is idempotent once the match has started", () => {
    it("a second ready call from the seat that completed the pair returns the SAME matchId/ticket, not a freshly minted one", async () => {
      const p1 = await mintIdentityToken("p1");
      const p2 = await mintIdentityToken("p2");
      const { roomCode } = await createLobby(p1);
      await join(roomCode, p1);
      await join(roomCode, p2);
      await ready(roomCode, p1);

      const firstReadyP2 = await ready(roomCode, p2);
      expect(firstReadyP2.status).toBe(200);
      const first = await jsonBody<LobbyStateResponse>(firstReadyP2);
      expect(first.status).toBe("started");
      expect(first.matchId).toBeTruthy();
      expect(first.ticket).toBeTruthy();

      // A retry (double-click, dropped response, naive client retry) —
      // on unpatched code this re-runs the whole start path: a brand new
      // `matchId` (a fresh `crypto.randomUUID()`), a second `MatchRoom`
      // seeded for it, and a freshly minted ticket that no longer matches
      // whatever `matchId` p1's own ticket (from ITS last poll) points
      // at.
      const secondReadyP2 = await ready(roomCode, p2);
      expect(secondReadyP2.status).toBe(200);
      const second = await jsonBody<LobbyStateResponse>(secondReadyP2);
      expect(second.status).toBe("started");
      expect(second.matchId).toBe(first.matchId);
      expect(second.ticket).toBe(first.ticket);

      // p1's own ticket (from the ORIGINAL start, not re-minted by p2's
      // retry) must still open the WebSocket for the match that
      // `first.matchId` names — proof no second `MatchRoom` superseded
      // it.
      const pollP1 = await callWorker(`/lobby/${roomCode}`, {
        headers: authHeader(p1),
      });
      const polledP1 = await jsonBody<LobbyStateResponse>(pollP1);
      expect(polledP1.matchId).toBe(first.matchId);
      expect(polledP1.ticket).toBeTruthy();
    });

    it("the seat that started the match ALSO gets the idempotent response on its own retried ready", async () => {
      const p1 = await mintIdentityToken("p1");
      const p2 = await mintIdentityToken("p2");
      const { roomCode } = await createLobby(p1);
      await join(roomCode, p1);
      await join(roomCode, p2);
      await ready(roomCode, p1);
      const readyP2 = await ready(roomCode, p2);
      const afterStart = await jsonBody<LobbyStateResponse>(readyP2);

      // p1 retries its OWN ready call after the match already started.
      const retryP1 = await ready(roomCode, p1);
      expect(retryP1.status).toBe(200);
      const retried = await jsonBody<LobbyStateResponse>(retryP1);
      expect(retried.status).toBe("started");
      expect(retried.matchId).toBe(afterStart.matchId);
    });

    it("returns 410 for a ready call once the lobby has expired", async () => {
      const p1 = await mintIdentityToken("p1");
      const { roomCode } = await createLobby(p1);
      await join(roomCode, p1);

      // Force the Lobby DO's own 10-minute expiry alarm to fire now,
      // rather than waiting for it in real time — mirrors the pattern
      // `__tests__/alarms.test.ts` uses for `MatchRoom`'s alarms.
      const stub = testEnv.LOBBY.get(testEnv.LOBBY.idFromName(roomCode));
      expect(await runDurableObjectAlarm(stub)).toBe(true);

      const res = await ready(roomCode, p1);
      expect(res.status).toBe(410);
      const body = await jsonBody<{ ok: false; reason: string }>(res);
      expect(body.reason).toBe("EXPIRED");
    });
  });

  describe("residual 2 (MEDIUM): Lobby DO rejects a malformed internal wallets header", () => {
    // Calls the `Lobby` Durable Object's `/internal/join` directly
    // (bypassing `index.ts`'s Worker routing entirely) to simulate the
    // ONE thing that could ever put a malformed value on this
    // Worker-to-DO-only channel: a bug somewhere upstream of
    // `verifyIdentityFromRequest`/`joinLobby`, never a real internet
    // caller (this endpoint isn't reachable from outside the Worker).
    // `parseWalletsHeader`'s own unit tests (`parseWalletsHeader.test.ts`)
    // cover every malformed shape in isolation; this proves the DO's
    // `fetch()` actually wires that result to a 401, not just that the
    // parser itself returns `{ok: false}`.
    it("returns 401 MALFORMED_WALLETS when the internal wallets header isn't a valid JSON array of addresses", async () => {
      const p1 = await mintIdentityToken("p1");
      const { roomCode } = await createLobby(p1);
      const stub = testEnv.LOBBY.get(testEnv.LOBBY.idFromName(roomCode));

      const res = await stub.fetch("http://lobby/internal/join", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-GoM-Player-Id": "p1",
          "X-GoM-Player-Wallets": "not valid json",
        },
        body: JSON.stringify({ deck: STARTER_DECK }),
      });
      expect(res.status).toBe(401);
      const body = await jsonBody<{ ok: false; reason: string }>(res);
      expect(body.reason).toBe("MALFORMED_WALLETS");
    });

    it("returns 401 MALFORMED_WALLETS when the header is a JSON array containing a non-address entry", async () => {
      const p1 = await mintIdentityToken("p1");
      const { roomCode } = await createLobby(p1);
      const stub = testEnv.LOBBY.get(testEnv.LOBBY.idFromName(roomCode));

      const res = await stub.fetch("http://lobby/internal/join", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-GoM-Player-Id": "p1",
          "X-GoM-Player-Wallets": JSON.stringify(["not-an-address"]),
        },
        body: JSON.stringify({ deck: STARTER_DECK }),
      });
      expect(res.status).toBe(401);
      const body = await jsonBody<{ ok: false; reason: string }>(res);
      expect(body.reason).toBe("MALFORMED_WALLETS");
    });
  });
});

// Finding 4: the leaderboard's sybil-resistance depends partly on a
// lobby never seeding a match with the same identity in both seats. The
// ordinary re-join path already treats a repeat join from an EXISTING
// occupant as an idempotent deck refresh (never a second seat) — these
// tests cover both that legitimate path stays unaffected AND that the
// new, explicit SELF_MATCH guard independently rejects the case where
// seatOrder/seats would otherwise disagree.
describe("SELF_MATCH guard (finding 4)", () => {
  it("a legitimate re-join (page refresh) from the SAME identity still just refreshes its own seat — never SELF_MATCH, never a second seat", async () => {
    const p1 = await mintIdentityToken("p1");
    const { roomCode } = await createLobby(p1);

    const first = await join(roomCode, p1);
    expect(first.status).toBe(201);

    const second = await join(roomCode, p1);
    expect(second.status).toBe(200); // refresh, not a rejection
    const body = await jsonBody<LobbyStateResponse>(second);
    expect(body.seats).toHaveLength(1);
  });

  it("rejects with 409 SELF_MATCH when the joining identity already occupies a seat, even if internal state diverges from the normal invariant", async () => {
    const p1 = await mintIdentityToken("p1");
    const { roomCode } = await createLobby(p1);
    await join(roomCode, p1);

    // Manufacture the divergence the ordinary `lobby.seats[playerId]`
    // idempotent-refresh check relies on NEVER happening: seatOrder
    // still lists "p1", but its `seats` entry is gone. This proves the
    // SELF_MATCH check is a REAL, independently-enforced guard against
    // "the same identity in both seats" — not just inert code shadowed
    // by the refresh branch, which this state deliberately routes around.
    const stub = testEnv.LOBBY.get(testEnv.LOBBY.idFromName(roomCode));
    await runInDurableObject(stub, async (_instance, state) => {
      const lobby = await state.storage.get<{
        seatOrder: string[];
        seats: Record<string, unknown>;
      }>("lobby");
      if (!lobby) throw new Error("lobby state missing in test setup");
      delete lobby.seats["p1"];
      await state.storage.put("lobby", lobby);
    });

    const res = await join(roomCode, p1);
    expect(res.status).toBe(409);
    const body = await jsonBody<{ ok: false; reason: string }>(res);
    expect(body.reason).toBe("SELF_MATCH");
  });
});
