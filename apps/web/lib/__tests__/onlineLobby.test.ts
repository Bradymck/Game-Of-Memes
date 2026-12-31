import { describe, expect, it } from "vitest";
import { mintTicket } from "@gom/protocol";
import type { LobbySeat, LobbyStateResponse } from "@gom/protocol";
import { IdentityMintError } from "../identityClient";
import { LobbyApiError } from "../lobbyApi";
import {
  classifyLobbyPhase,
  consumedTicketStorageKey,
  decideLobbyUpdate,
  describeLobbyFailure,
  extractTicketJti,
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

describe("decideLobbyUpdate (finding 14)", () => {
  it("shows the lobby while not yet ready to connect, regardless of identity availability", () => {
    expect(decideLobbyUpdate(state({ status: "waiting" }), true)).toEqual({
      kind: "show-lobby",
    });
    expect(decideLobbyUpdate(state({ status: "ready" }), false)).toEqual({
      kind: "show-lobby",
    });
  });

  it("connects once ready AND an identity token is available", () => {
    expect(
      decideLobbyUpdate(
        state({ status: "started", matchId: "m1", ticket: "t1" }),
        true,
      ),
    ).toEqual({ kind: "connect", matchId: "m1", ticket: "t1" });
  });

  it("returns an honest error, never a silent no-op, when ready to connect but no identity token is available", () => {
    const decision = decideLobbyUpdate(
      state({ status: "started", matchId: "m1", ticket: "t1" }),
      false,
    );
    expect(decision.kind).toBe("error");
    if (decision.kind === "error") {
      expect(decision.message.length).toBeGreaterThan(0);
    }
  });
});

describe("extractTicketJti (finding 11)", () => {
  const SECRET = "test-only-ticket-secret";

  it("reads the jti out of a real signed ticket without needing the secret to verify it", async () => {
    const now = Math.floor(Date.now() / 1000);
    const ticket = await mintTicket(
      {
        matchId: "m1",
        playerId: "p1",
        jti: "jti-abc-123",
        iat: now,
        exp: now + 30,
        aud: "gom-match",
      },
      SECRET,
    );

    expect(extractTicketJti(ticket)).toBe("jti-abc-123");
  });

  it("returns null for garbage input instead of throwing", () => {
    expect(extractTicketJti("not-a-real-ticket")).toBeNull();
    expect(extractTicketJti("")).toBeNull();
    expect(extractTicketJti("a.b.c")).toBeNull();
  });
});

describe("consumedTicketStorageKey", () => {
  it("is unique per matchId", () => {
    expect(consumedTicketStorageKey("m1")).not.toBe(
      consumedTicketStorageKey("m2"),
    );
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

  // Residual 3 (ops): before this fix, a typed lobby rejection's
  // `reason` code (e.g. `VENDOR_BUDGET_EXCEEDED`) was silently dropped —
  // every 429 rendered the exact same generic copy whether it was an
  // ordinary rate limit or a real pending-card-verification budget
  // rejection, with no visible code the player could report.
  describe("residual 3 (ops): surfaces the server's typed reason code", () => {
    it("REGRESSION: includes VENDOR_BUDGET_EXCEEDED in the message when the join/ready rejection carries that reason", () => {
      const error = new LobbyApiError(429, "irrelevant raw message", {
        ok: false,
        reason: "VENDOR_BUDGET_EXCEEDED",
        message: "vendor fetch budget exceeded for this identity",
      });
      expect(lobbyErrorMessage(error)).toContain("VENDOR_BUDGET_EXCEEDED");
      // Still honest, non-technical base copy — the code is additive.
      expect(lobbyErrorMessage(error)).toMatch(/wait a moment/i);
    });

    it("includes a different typed reason (e.g. TOKEN_NOT_OWNED) too — not hardcoded to only the budget case", () => {
      const error = new LobbyApiError(422, "irrelevant raw message", {
        ok: false,
        reason: "TOKEN_NOT_OWNED",
      });
      expect(lobbyErrorMessage(error)).toContain("TOKEN_NOT_OWNED");
    });

    it("falls back to the plain per-status copy when the body carries no reason (e.g. a plain per-IP rate limit)", () => {
      const error = new LobbyApiError(429, "irrelevant raw message", {
        error: "rate limited",
      });
      expect(lobbyErrorMessage(error)).toBe(
        "Too many attempts. Wait a moment and try again.",
      );
    });

    it("falls back to the plain per-status copy when there is no body at all", () => {
      const error = new LobbyApiError(429, "irrelevant raw message");
      expect(lobbyErrorMessage(error)).toBe(
        "Too many attempts. Wait a moment and try again.",
      );
    });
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

  // Residual 4 (LOW, fixed): `handleIdentityRequest.ts` can now return
  // 503 `IDENTITY_LOOKUP_FAILED` (a real Privy token whose wallet lookup
  // failed transiently) — the client must show a retry-oriented message
  // with the code visible, never the generic status-agnostic fallback.
  it("REGRESSION (residual 4): gives a retry-oriented, code-visible message for 503 (IDENTITY_LOOKUP_FAILED)", () => {
    const message = identityMintErrorMessage(
      new IdentityMintError(503, "IDENTITY_LOOKUP_FAILED"),
    );
    expect(message).toMatch(/try again/i);
    expect(message).toContain("IDENTITY_LOOKUP_FAILED");
  });

  it("never echoes the raw server message text", () => {
    const error = new IdentityMintError(
      500,
      "some internal detail nobody should see",
    );
    expect(identityMintErrorMessage(error)).not.toContain("internal detail");
  });
});
