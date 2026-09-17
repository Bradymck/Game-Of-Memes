import { describe, expect, it } from "vitest";
import {
  ResyncRequestSchema,
  ServerMessageSchema,
  SinceRequestSchema,
} from "../src/serverMessage";
import { PROTOCOL_VERSION } from "../src/version";

const VIEW_FIXTURE = {
  matchId: "m1",
  contentVersion: "0.0.0",
  phase: "main" as const,
  turnNumber: 1,
  activePlayerId: "p1",
  you: "p1",
  winnerId: null,
  self: {
    heroHealth: 30,
    heroArmor: 0,
    mana: 1,
    maxMana: 1,
    hand: [],
    board: [],
    graveyard: [],
    artifact: null,
    deckCount: 26,
    fatigueCounter: 0,
    hasMulliganed: true,
  },
  opponent: {
    id: "p2",
    heroHealth: 30,
    heroArmor: 0,
    mana: 1,
    maxMana: 1,
    handCount: 4,
    board: [],
    graveyard: [],
    artifact: null,
    deckCount: 26,
    fatigueCounter: 0,
  },
};

describe("ServerMessageSchema", () => {
  it("round-trips an events message", () => {
    const msg = {
      type: "events" as const,
      v: PROTOCOL_VERSION,
      serverSeq: 5,
      ackClientSeq: 3,
      events: [{ type: "TurnStarted" as const, playerId: "p1", turnNumber: 2 }],
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("round-trips an events message with no ack (server-initiated)", () => {
    const msg = {
      type: "events" as const,
      v: PROTOCOL_VERSION,
      serverSeq: 6,
      events: [],
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("round-trips a resync message", () => {
    const msg = {
      type: "resync" as const,
      v: PROTOCOL_VERSION,
      serverSeq: 10,
      view: VIEW_FIXTURE,
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("round-trips a welcome message", () => {
    const msg = {
      type: "welcome" as const,
      v: PROTOCOL_VERSION,
      serverSeq: 0,
      view: VIEW_FIXTURE,
      reconnectToken: "tok_abc123",
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("round-trips a rejected message with an engine error code", () => {
    const msg = {
      type: "rejected" as const,
      v: PROTOCOL_VERSION,
      clientSeq: 4,
      reason: "It is not your turn.",
      code: "NOT_YOUR_TURN" as const,
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("round-trips a rejected message with a protocol-only code", () => {
    const msg = {
      type: "rejected" as const,
      v: PROTOCOL_VERSION,
      clientSeq: 0,
      reason: "This command was signed for a different seat.",
      code: "WRONG_SEAT" as const,
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("round-trips an error message", () => {
    const msg = {
      type: "error" as const,
      v: PROTOCOL_VERSION,
      message: "internal error",
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("rejects an unknown discriminant", () => {
    expect(() =>
      ServerMessageSchema.parse({ type: "ping", v: PROTOCOL_VERSION }),
    ).toThrow();
  });

  it("rejects a rejected message with an invalid code", () => {
    expect(() =>
      ServerMessageSchema.parse({
        type: "rejected",
        v: PROTOCOL_VERSION,
        clientSeq: 0,
        reason: "nope",
        code: "MADE_UP_CODE",
      }),
    ).toThrow();
  });
});

describe("SinceRequestSchema", () => {
  it("round-trips a since request", () => {
    const msg = {
      type: "since" as const,
      v: PROTOCOL_VERSION,
      lastSeenSeq: 12,
    };
    expect(SinceRequestSchema.parse(msg)).toEqual(msg);
  });
});

describe("ResyncRequestSchema", () => {
  it("round-trips a resync request", () => {
    const msg = { type: "resync" as const, v: PROTOCOL_VERSION };
    expect(ResyncRequestSchema.parse(msg)).toEqual(msg);
  });
});
