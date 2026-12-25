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
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  // Finding 3: the rotating reconnect token is gone entirely — reconnect
  // now re-uses the identity token, so `welcome` has nothing left to
  // rotate. A message still carrying the old field must fail `.strict()`.
  // Stage 4b1: `deadlineAt`/`lastAppliedClientSeq` (see `serverMessage.ts`'s
  // doc comments) are additive and OPTIONAL specifically so the fixtures
  // above (written before either field existed) keep round-tripping
  // unchanged — these cases cover the fields actually being present.
  it("round-trips a welcome message carrying deadlineAt and lastAppliedClientSeq", () => {
    const msg = {
      type: "welcome" as const,
      v: PROTOCOL_VERSION,
      serverSeq: 0,
      view: VIEW_FIXTURE,
      deadlineAt: 1_700_000_075_000,
      lastAppliedClientSeq: -1,
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("round-trips a welcome message with a null deadlineAt (no timer running)", () => {
    const msg = {
      type: "welcome" as const,
      v: PROTOCOL_VERSION,
      serverSeq: 0,
      view: VIEW_FIXTURE,
      deadlineAt: null,
      lastAppliedClientSeq: 3,
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("round-trips an events message carrying deadlineAt", () => {
    const msg = {
      type: "events" as const,
      v: PROTOCOL_VERSION,
      serverSeq: 5,
      events: [{ type: "TurnStarted" as const, playerId: "p1", turnNumber: 2 }],
      deadlineAt: 1_700_000_075_000,
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("round-trips a resync message carrying a null deadlineAt", () => {
    const msg = {
      type: "resync" as const,
      v: PROTOCOL_VERSION,
      serverSeq: 10,
      view: VIEW_FIXTURE,
      deadlineAt: null,
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("rejects a negative lastAppliedClientSeq below the -1 sentinel", () => {
    expect(() =>
      ServerMessageSchema.parse({
        type: "welcome",
        v: PROTOCOL_VERSION,
        serverSeq: 0,
        view: VIEW_FIXTURE,
        lastAppliedClientSeq: -2,
      }),
    ).toThrow();
  });

  it("rejects a welcome message still carrying the removed reconnectToken", () => {
    expect(() =>
      ServerMessageSchema.parse({
        type: "welcome",
        v: PROTOCOL_VERSION,
        serverSeq: 0,
        view: VIEW_FIXTURE,
        reconnectToken: "tok_abc123",
      }),
    ).toThrow();
  });

  it("round-trips a duplicate-ack message", () => {
    const msg = {
      type: "duplicate" as const,
      v: PROTOCOL_VERSION,
      clientSeq: 3,
    };
    expect(ServerMessageSchema.parse(msg)).toEqual(msg);
  });

  it("round-trips a rejected message with the new sequencing codes", () => {
    for (const code of ["STALE_SEQ", "FUTURE_SEQ"] as const) {
      const msg = {
        type: "rejected" as const,
        v: PROTOCOL_VERSION,
        clientSeq: 0,
        reason: "sequencing",
        code,
      };
      expect(ServerMessageSchema.parse(msg)).toEqual(msg);
    }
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

  // Finding 13: `-1` is the "I have seen nothing yet" sentinel — a client
  // must be able to express it to receive the full tail starting at
  // serverSeq 0 (a strict `-1 < 0` bound made this inexpressible before).
  it('round-trips lastSeenSeq: -1 (the "seen nothing yet" sentinel)', () => {
    const msg = {
      type: "since" as const,
      v: PROTOCOL_VERSION,
      lastSeenSeq: -1,
    };
    expect(SinceRequestSchema.parse(msg)).toEqual(msg);
  });

  it("rejects lastSeenSeq below -1", () => {
    expect(() =>
      SinceRequestSchema.parse({
        type: "since",
        v: PROTOCOL_VERSION,
        lastSeenSeq: -2,
      }),
    ).toThrow();
  });

  it("rejects an unrecognized extra field", () => {
    expect(() =>
      SinceRequestSchema.parse({
        type: "since",
        v: PROTOCOL_VERSION,
        lastSeenSeq: 0,
        extra: true,
      }),
    ).toThrow();
  });
});

describe("ResyncRequestSchema", () => {
  it("round-trips a resync request", () => {
    const msg = { type: "resync" as const, v: PROTOCOL_VERSION };
    expect(ResyncRequestSchema.parse(msg)).toEqual(msg);
  });
});
