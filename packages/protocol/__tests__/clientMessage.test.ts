import { describe, expect, it } from "vitest";
import { ClientMessageSchema } from "../src/clientMessage";
import { PROTOCOL_VERSION } from "../src/version";

describe("ClientMessageSchema", () => {
  it("round-trips a valid client message", () => {
    const msg = {
      v: PROTOCOL_VERSION,
      clientSeq: 7,
      matchId: "m1",
      command: { type: "EndTurn" as const, playerId: "p1" },
    };
    expect(ClientMessageSchema.parse(msg)).toEqual(msg);
  });

  it("rejects a stale/future protocol version", () => {
    const msg = {
      v: 999,
      clientSeq: 1,
      matchId: "m1",
      command: { type: "EndTurn", playerId: "p1" },
    };
    expect(() => ClientMessageSchema.parse(msg)).toThrow();
  });

  it("rejects a negative clientSeq", () => {
    const msg = {
      v: PROTOCOL_VERSION,
      clientSeq: -1,
      matchId: "m1",
      command: { type: "EndTurn", playerId: "p1" },
    };
    expect(() => ClientMessageSchema.parse(msg)).toThrow();
  });

  it("rejects a malformed embedded command", () => {
    const msg = {
      v: PROTOCOL_VERSION,
      clientSeq: 1,
      matchId: "m1",
      command: { type: "PlayCard", playerId: "p1" /* missing instanceId */ },
    };
    expect(() => ClientMessageSchema.parse(msg)).toThrow();
  });
});
