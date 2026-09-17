import type { CreateLobbyResponse, LobbyStateResponse } from "@gom/protocol";
import { describe, expect, it } from "vitest";
import { buildStarterDeck, callWorker, jsonBody } from "./helpers";

const STARTER_DECK = buildStarterDeck();

async function createLobby(): Promise<CreateLobbyResponse> {
  const res = await callWorker("/lobby", { method: "POST" });
  expect(res.status).toBe(201);
  return jsonBody<CreateLobbyResponse>(res);
}

async function join(roomCode: string, playerId: string): Promise<Response> {
  return callWorker(`/lobby/${roomCode}/join`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ playerId, deck: STARTER_DECK }),
  });
}

async function ready(roomCode: string, playerId: string): Promise<Response> {
  return callWorker(`/lobby/${roomCode}/ready`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ playerId }),
  });
}

describe("lobby HTTP API", () => {
  it("creates a room with a 6-character code", async () => {
    const { roomCode, lobbyId } = await createLobby();
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(lobbyId).toBe(roomCode);
  });

  it("full flow: create -> join p1 -> join p2 -> both ready -> tickets issued", async () => {
    const { roomCode } = await createLobby();

    const joinP1 = await join(roomCode, "p1");
    expect(joinP1.status).toBe(201);
    const stateAfterP1 = await jsonBody<LobbyStateResponse>(joinP1);
    expect(stateAfterP1.status).toBe("waiting");
    expect(stateAfterP1.seats).toHaveLength(1);

    const joinP2 = await join(roomCode, "p2");
    expect(joinP2.status).toBe(201);
    const stateAfterP2 = await jsonBody<LobbyStateResponse>(joinP2);
    expect(stateAfterP2.status).toBe("connected");
    expect(stateAfterP2.seats).toHaveLength(2);

    const readyP1 = await ready(roomCode, "p1");
    expect(readyP1.status).toBe(200);
    const stateReadyP1 = await jsonBody<LobbyStateResponse>(readyP1);
    expect(stateReadyP1.status).toBe("ready");
    expect(stateReadyP1.ticket).toBeUndefined();

    const readyP2 = await ready(roomCode, "p2");
    expect(readyP2.status).toBe(200);
    const stateReadyP2 = await jsonBody<LobbyStateResponse>(readyP2);
    expect(stateReadyP2.status).toBe("started");
    expect(stateReadyP2.matchId).toBeTruthy();
    // p2's own `ready` call completed the pair, so p2 gets its ticket
    // synchronously in this same response.
    expect(stateReadyP2.ticket).toBeTruthy();

    // p1 already returned before the match existed — its own next poll
    // (GET /lobby/:code?playerId=p1) is how it learns the match started
    // and receives ITS ticket.
    const pollP1 = await callWorker(`/lobby/${roomCode}?playerId=p1`);
    expect(pollP1.status).toBe(200);
    const polledStateP1 = await jsonBody<LobbyStateResponse>(pollP1);
    expect(polledStateP1.status).toBe("started");
    expect(polledStateP1.matchId).toBe(stateReadyP2.matchId);
    expect(polledStateP1.ticket).toBeTruthy();
    expect(polledStateP1.ticket).not.toBe(stateReadyP2.ticket);

    // Polling as a non-seated player (or with no playerId) never leaks a
    // ticket.
    const pollAnon = await callWorker(`/lobby/${roomCode}`);
    const polledAnon = await jsonBody<LobbyStateResponse>(pollAnon);
    expect(polledAnon.ticket).toBeUndefined();
  });

  it("rejects a third distinct player once the room is full", async () => {
    const { roomCode } = await createLobby();
    await join(roomCode, "p1");
    await join(roomCode, "p2");

    const thirdJoin = await join(roomCode, "p3");
    expect(thirdJoin.status).toBe(409);
  });

  it("is idempotent: the same playerId re-joining just updates its deck", async () => {
    const { roomCode } = await createLobby();
    const first = await join(roomCode, "p1");
    expect(first.status).toBe(201);

    const second = await join(roomCode, "p1");
    expect(second.status).toBe(200);
    const state = await jsonBody<LobbyStateResponse>(second);
    expect(state.seats).toHaveLength(1);
    expect(state.seats[0]?.playerId).toBe("p1");
  });

  it("returns 404 for an unknown room code", async () => {
    const res = await callWorker("/lobby/ZZZZZZ/join", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ playerId: "p1", deck: STARTER_DECK }),
    });
    expect(res.status).toBe(404);
  });
});
