import { describe, expect, it } from "vitest";
import { ClientMessageSchema } from "../src/clientMessage";
import { ServerMessageSchema } from "../src/serverMessage";
import { PROTOCOL_VERSION } from "../src/version";

describe("PROTOCOL_VERSION", () => {
  it("is a positive integer", () => {
    expect(Number.isInteger(PROTOCOL_VERSION)).toBe(true);
    expect(PROTOCOL_VERSION).toBeGreaterThan(0);
  });

  it("rejects a ClientMessage from a stale (older) client version", () => {
    const stale = {
      v: PROTOCOL_VERSION - 1,
      clientSeq: 0,
      matchId: "m1",
      command: { type: "EndTurn", playerId: "p1" },
    };
    expect(ClientMessageSchema.safeParse(stale).success).toBe(false);
  });

  it("rejects a ClientMessage from a newer-than-server client version", () => {
    const future = {
      v: PROTOCOL_VERSION + 1,
      clientSeq: 0,
      matchId: "m1",
      command: { type: "EndTurn", playerId: "p1" },
    };
    expect(ClientMessageSchema.safeParse(future).success).toBe(false);
  });

  it("rejects a ServerMessage stamped with the wrong version", () => {
    const stale = {
      type: "error",
      v: PROTOCOL_VERSION - 1,
      message: "old server",
    };
    expect(ServerMessageSchema.safeParse(stale).success).toBe(false);
  });
});
