import { describe, expect, it } from "vitest";
import type { LobbySeat, LobbyStateResponse } from "@gom/protocol";
import { LobbyApiError } from "../lobbyApi";
import {
  classifyLobbyPhase,
  describeLobbyFailure,
  isReadyToConnect,
  lobbyErrorMessage,
  mySeat,
  opponentSeat,
} from "../onlineLobby";

function seat(overrides: Partial<LobbySeat> = {}): LobbySeat {
  return {
    seat: "p1",
    ready: false,
    hasTicket: false,
    you: false,
    ...overrides,
  };
}

function state(
  overrides: Partial<LobbyStateResponse> = {},
): LobbyStateResponse {
  return {
    roomCode: "ABCDEF",
    status: "waiting",
    seats: [],
    ...overrides,
  };
}

describe("mySeat / opponentSeat", () => {
  it("finds the caller's own seat via the you marker", () => {
    const s = state({
      seats: [
        seat({ seat: "p1", you: true }),
        seat({ seat: "p2", you: false }),
      ],
    });
    expect(mySeat(s)?.seat).toBe("p1");
    expect(opponentSeat(s)?.seat).toBe("p2");
  });

  it("returns undefined when the caller hasn't joined yet", () => {
    const s = state({ seats: [seat({ seat: "p1", you: false })] });
    expect(mySeat(s)).toBeUndefined();
    expect(opponentSeat(s)?.seat).toBe("p1");
  });
});

describe("classifyLobbyPhase", () => {
  it("is waiting-for-opponent with fewer than two seats", () => {
    expect(classifyLobbyPhase(state({ seats: [] }))).toBe(
      "waiting-for-opponent",
    );
    expect(classifyLobbyPhase(state({ seats: [seat({ you: true })] }))).toBe(
      "waiting-for-opponent",
    );
  });

  it("is connected-not-ready with two seats and neither ready", () => {
    const s = state({
      seats: [
        seat({ seat: "p1", you: true, ready: false }),
        seat({ seat: "p2", you: false, ready: false }),
      ],
    });
    expect(classifyLobbyPhase(s)).toBe("connected-not-ready");
  });

  it("is ready-waiting-for-opponent once this seat has readied but the other hasn't", () => {
    const s = state({
      seats: [
        seat({ seat: "p1", you: true, ready: true }),
        seat({ seat: "p2", you: false, ready: false }),
      ],
    });
    expect(classifyLobbyPhase(s)).toBe("ready-waiting-for-opponent");
  });

  it("is connected-not-ready (not ready-waiting) when only the OTHER seat is ready", () => {
    const s = state({
      seats: [
        seat({ seat: "p1", you: true, ready: false }),
        seat({ seat: "p2", you: false, ready: true }),
      ],
    });
    expect(classifyLobbyPhase(s)).toBe("connected-not-ready");
  });

  it("is both-ready once every seat is ready", () => {
    const s = state({
      status: "ready",
      seats: [
        seat({ seat: "p1", you: true, ready: true }),
        seat({ seat: "p2", you: false, ready: true }),
      ],
    });
    expect(classifyLobbyPhase(s)).toBe("both-ready");
  });

  it("is started once status flips, regardless of seat readiness bookkeeping", () => {
    const s = state({
      status: "started",
      matchId: "m1",
      seats: [
        seat({ seat: "p1", you: true, ready: true }),
        seat({ seat: "p2", you: false, ready: true }),
      ],
    });
    expect(classifyLobbyPhase(s)).toBe("started");
  });
});

describe("isReadyToConnect", () => {
  it("is false until status is started", () => {
    expect(isReadyToConnect(state({ status: "ready" }))).toBe(false);
  });

  it("is false when started but this seat's own ticket hasn't arrived yet", () => {
    expect(isReadyToConnect(state({ status: "started", matchId: "m1" }))).toBe(
      false,
    );
  });

  it("is true once status, matchId, and this seat's ticket are all present", () => {
    expect(
      isReadyToConnect(
        state({ status: "started", matchId: "m1", ticket: "t1" }),
      ),
    ).toBe(true);
  });
});

describe("lobbyErrorMessage", () => {
  it.each([
    [401, /session expired/i],
    [404, /not found/i],
    [409, /full/i],
    [410, /expired/i],
    [422, /deck was rejected/i],
    [429, /wait a moment/i],
    [500, /something went wrong/i],
  ] as const)("gives honest copy for status %i", (status, pattern) => {
    const error = new LobbyApiError(status, "irrelevant raw message");
    expect(lobbyErrorMessage(error)).toMatch(pattern);
  });

  it("never echoes the raw server message text", () => {
    const error = new LobbyApiError(
      404,
      "some internal detail nobody should see",
    );
    expect(lobbyErrorMessage(error)).not.toContain("internal detail");
  });
});

describe("describeLobbyFailure", () => {
  it("delegates to lobbyErrorMessage for a LobbyApiError", () => {
    const error = new LobbyApiError(410, "expired");
    expect(describeLobbyFailure(error)).toBe(lobbyErrorMessage(error));
  });

  it("gives a generic, honest message for a non-LobbyApiError failure", () => {
    expect(describeLobbyFailure(new TypeError("network down"))).toMatch(
      /could not reach the match server/i,
    );
  });
});
