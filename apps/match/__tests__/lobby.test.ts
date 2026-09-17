import type { CreateLobbyResponse, LobbyStateResponse } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import {
  authHeader,
  buildStarterDeck,
  callWorker,
  jsonBody,
  mintIdentityToken,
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
});
