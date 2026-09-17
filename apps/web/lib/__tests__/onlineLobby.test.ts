import { describe, expect, it } from "vitest";
import type { LobbySeat, LobbyStateResponse } from "@gom/protocol";
import { IdentityMintError } from "../identityClient";
import { LobbyApiError } from "../lobbyApi";
import {
  classifyLobbyPhase,
  describeLobbyFailure,
  identityMintErrorMessage,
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

  it("delegates to identityMintErrorMessage for an IdentityMintError", () => {
    const error = new IdentityMintError(429, "rate limited");
    expect(describeLobbyFailure(error)).toBe(identityMintErrorMessage(error));
  });

  it("never claims a connectivity problem for a 429 identity-mint failure", () => {
    // Regression: found by stage 4c's rate-limit-spam verification —
    // `POST /api/lobby/identity` throws `IdentityMintError`, not
    // `LobbyApiError`, so this used to fall through to the generic
    // "could not reach the match server" copy even though the request
    // reached the server fine and was deliberately rate-limited.
    const error = new IdentityMintError(429, "rate limited");
    const message = describeLobbyFailure(error);
    expect(message).not.toMatch(/could not reach the match server/i);
    expect(message).toMatch(/too many attempts/i);
  });

  it("gives a generic, honest message for a non-typed failure", () => {
    expect(describeLobbyFailure(new TypeError("network down"))).toMatch(
      /could not reach the match server/i,
    );
  });
});

describe("identityMintErrorMessage", () => {
  it("gives honest copy for 401 (unauthenticated)", () => {
    expect(identityMintErrorMessage(new IdentityMintError(401, "x"))).toMatch(
      /session expired/i,
    );
  });

  it("gives honest copy for 429 (rate limited)", () => {
    expect(identityMintErrorMessage(new IdentityMintError(429, "x"))).toMatch(
      /too many attempts/i,
    );
  });

  it("never echoes the raw server message text", () => {
    const error = new IdentityMintError(
      500,
      "some internal detail nobody should see",
    );
    expect(identityMintErrorMessage(error)).not.toContain("internal detail");
  });
});
