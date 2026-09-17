import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LobbyApiError,
  createLobby,
  getLobby,
  joinLobby,
  readyLobby,
} from "../lobbyApi";

const ORIGINAL_URL = process.env.NEXT_PUBLIC_MATCH_SERVER_URL;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function emptyResponse(status: number): Response {
  return new Response(null, { status });
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_MATCH_SERVER_URL = "http://localhost:8787";
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  process.env.NEXT_PUBLIC_MATCH_SERVER_URL = ORIGINAL_URL;
  vi.unstubAllGlobals();
});

function fetchMock() {
  return vi.mocked(globalThis.fetch);
}

describe("createLobby", () => {
  it("POSTs /lobby with the identity bearer token and parses CreateLobbyResponse", async () => {
    fetchMock().mockResolvedValue(
      jsonResponse({ roomCode: "ABC123", lobbyId: "lobby-1" }),
    );

    const result = await createLobby("id-token-1");

    expect(result).toEqual({ roomCode: "ABC123", lobbyId: "lobby-1" });
    const [url, init] = fetchMock().mock.calls[0]!;
    expect(url).toBe("http://localhost:8787/lobby");
    expect((init as RequestInit).method).toBe("POST");
    expect(
      new Headers((init as RequestInit).headers).get("Authorization"),
    ).toBe("Bearer id-token-1");
  });

  it("throws a zod error if the server's response doesn't match CreateLobbyResponseSchema", async () => {
    fetchMock().mockResolvedValue(jsonResponse({ notARoomCode: true }));
    await expect(createLobby("id-token-1")).rejects.toThrow();
  });
});

describe("joinLobby", () => {
  it("POSTs the deck as JSON and parses LobbyStateResponse", async () => {
    fetchMock().mockResolvedValue(
      jsonResponse({
        roomCode: "ABC123",
        status: "connected",
        seats: [
          { seat: "p1", ready: false, hasTicket: false, you: false },
          { seat: "p2", ready: false, hasTicket: false, you: true },
        ],
      }),
    );

    const result = await joinLobby("id-token-2", "ABC123", [
      "card-a",
      "card-b",
    ]);

    expect(result.status).toBe("connected");
    const [url, init] = fetchMock().mock.calls[0]!;
    expect(url).toBe("http://localhost:8787/lobby/ABC123/join");
    const req = init as RequestInit;
    expect(req.method).toBe("POST");
    expect(JSON.parse(req.body as string)).toEqual({
      deck: ["card-a", "card-b"],
    });
    expect(new Headers(req.headers).get("Content-Type")).toBe(
      "application/json",
    );
  });
});

describe("readyLobby", () => {
  it("POSTs an empty body and parses ReadyResponse, including a ticket once present", async () => {
    fetchMock().mockResolvedValue(
      jsonResponse({ status: "started", matchId: "m1", ticket: "tick3t" }),
    );

    const result = await readyLobby("id-token-3", "ABC123");

    expect(result).toEqual({
      status: "started",
      matchId: "m1",
      ticket: "tick3t",
    });
    const [url, init] = fetchMock().mock.calls[0]!;
    expect(url).toBe("http://localhost:8787/lobby/ABC123/ready");
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({});
  });
});

describe("getLobby", () => {
  it("GETs the room's state", async () => {
    fetchMock().mockResolvedValue(
      jsonResponse({
        roomCode: "ABC123",
        status: "waiting",
        seats: [{ seat: "p1", ready: false, hasTicket: false, you: true }],
      }),
    );

    const result = await getLobby("id-token-4", "ABC123");

    expect(result.status).toBe("waiting");
    const [url, init] = fetchMock().mock.calls[0]!;
    expect(url).toBe("http://localhost:8787/lobby/ABC123");
    expect((init as RequestInit).method).toBe("GET");
  });
});

describe("error mapping", () => {
  it.each([401, 404, 409, 410, 422, 429] as const)(
    "surfaces a %d response as a LobbyApiError with that status and the server's message",
    async (status) => {
      fetchMock().mockResolvedValue(jsonResponse({ error: "nope" }, status));

      const err = await getLobby("id-token-5", "ABC123").catch(
        (e: unknown) => e,
      );

      expect(err).toBeInstanceOf(LobbyApiError);
      expect((err as LobbyApiError).status).toBe(status);
      expect((err as LobbyApiError).message).toBe("nope");
      expect((err as LobbyApiError).body).toEqual({ error: "nope" });
    },
  );

  it("still throws a LobbyApiError for a non-2xx response with no JSON body", async () => {
    fetchMock().mockResolvedValue(emptyResponse(404));

    const err = await getLobby("id-token-6", "ABC123").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(LobbyApiError);
    expect((err as LobbyApiError).status).toBe(404);
    expect((err as LobbyApiError).message).toMatch(/status 404/);
  });
});
