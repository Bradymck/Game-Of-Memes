import { describe, expect, it } from "vitest";
import {
  CreateLobbyResponseSchema,
  JoinLobbyRequestSchema,
  LobbyStateResponseSchema,
  MatchTicketPayloadSchema,
  ReadyRequestSchema,
  ReadyResponseSchema,
  formatWsSubprotocol,
  parseWsSubprotocol,
} from "../src/lobby";
import { PROTOCOL_VERSION } from "../src/version";

describe("CreateLobbyResponseSchema", () => {
  it("round-trips", () => {
    const res = { roomCode: "ABCD23", lobbyId: "lobby_1" };
    expect(CreateLobbyResponseSchema.parse(res)).toEqual(res);
  });

  it("rejects a room code with an ambiguous glyph position but wrong length", () => {
    expect(() =>
      CreateLobbyResponseSchema.parse({ roomCode: "ABC", lobbyId: "x" }),
    ).toThrow();
  });
});

describe("JoinLobbyRequestSchema", () => {
  it("round-trips", () => {
    const req = { playerId: "p1", deck: Array(30).fill("common-pup") };
    expect(JoinLobbyRequestSchema.parse(req)).toEqual(req);
  });

  it("rejects an empty playerId", () => {
    expect(() =>
      JoinLobbyRequestSchema.parse({ playerId: "", deck: [] }),
    ).toThrow();
  });
});

describe("LobbyStateResponseSchema", () => {
  it("round-trips a waiting lobby", () => {
    const res = {
      roomCode: "ABCD23",
      status: "waiting" as const,
      seats: [{ playerId: "p1", ready: false, hasTicket: false }],
    };
    expect(LobbyStateResponseSchema.parse(res)).toEqual(res);
  });

  it("round-trips a started lobby with a matchId", () => {
    const res = {
      roomCode: "ABCD23",
      status: "started" as const,
      seats: [
        { playerId: "p1", ready: true, hasTicket: true },
        { playerId: "p2", ready: true, hasTicket: true },
      ],
      matchId: "m1",
    };
    expect(LobbyStateResponseSchema.parse(res)).toEqual(res);
  });

  it("round-trips a started lobby carrying the calling seat's ticket", () => {
    const res = {
      roomCode: "ABCD23",
      status: "started" as const,
      seats: [
        { playerId: "p1", ready: true, hasTicket: true },
        { playerId: "p2", ready: true, hasTicket: true },
      ],
      matchId: "m1",
      ticket: "payload.signature",
    };
    expect(LobbyStateResponseSchema.parse(res)).toEqual(res);
  });

  it("rejects an invalid status", () => {
    expect(() =>
      LobbyStateResponseSchema.parse({
        roomCode: "ABCD23",
        status: "cancelled",
        seats: [],
      }),
    ).toThrow();
  });
});

describe("ReadyRequestSchema / ReadyResponseSchema", () => {
  it("round-trips a ready request", () => {
    const req = { playerId: "p1" };
    expect(ReadyRequestSchema.parse(req)).toEqual(req);
  });

  it("round-trips a ready response with a ticket", () => {
    const res = { status: "started" as const, matchId: "m1", ticket: "t1" };
    expect(ReadyResponseSchema.parse(res)).toEqual(res);
  });
});

describe("MatchTicketPayloadSchema", () => {
  it("round-trips", () => {
    const payload = {
      matchId: "m1",
      playerId: "p1",
      jti: "jti_1",
      exp: 1_800_000_000,
    };
    expect(MatchTicketPayloadSchema.parse(payload)).toEqual(payload);
  });
});

describe("WebSocket subprotocol encode/decode", () => {
  it("round-trips a ticket through format/parse", () => {
    const header = formatWsSubprotocol("ticket", "abc.def-ghi");
    expect(header).toBe(`gom.v${PROTOCOL_VERSION}, ticket.abc.def-ghi`);
    expect(parseWsSubprotocol(header)).toEqual({
      version: PROTOCOL_VERSION,
      kind: "ticket",
      token: "abc.def-ghi",
    });
  });

  it("round-trips a reconnect token through format/parse", () => {
    const header = formatWsSubprotocol("reconnect", "tok_xyz");
    expect(header).toBe(`gom.v${PROTOCOL_VERSION}, reconnect.tok_xyz`);
    expect(parseWsSubprotocol(header)).toEqual({
      version: PROTOCOL_VERSION,
      kind: "reconnect",
      token: "tok_xyz",
    });
  });

  it("returns null for a header missing the credential part", () => {
    expect(parseWsSubprotocol(`gom.v${PROTOCOL_VERSION}`)).toBeNull();
  });

  it("returns null for a null header", () => {
    expect(parseWsSubprotocol(null)).toBeNull();
  });
});
