import { describe, expect, it } from "vitest";
import { CommandSchema, TargetRefSchema } from "../src/command";

const HERO_TARGET = { kind: "hero" as const, playerId: "p2" };
const MINION_TARGET = { kind: "minion" as const, instanceId: "p2-3" };

describe("TargetRefSchema", () => {
  it("round-trips a hero target", () => {
    expect(TargetRefSchema.parse(HERO_TARGET)).toEqual(HERO_TARGET);
  });

  it("round-trips a minion target", () => {
    expect(TargetRefSchema.parse(MINION_TARGET)).toEqual(MINION_TARGET);
  });

  it("rejects an unknown kind", () => {
    expect(() =>
      TargetRefSchema.parse({ kind: "hand", instanceId: "x" }),
    ).toThrow();
  });
});

describe("CommandSchema", () => {
  it("round-trips Mulligan", () => {
    const cmd = {
      type: "Mulligan" as const,
      playerId: "p1",
      keepInstanceIds: ["p1-0", "p1-2"],
    };
    expect(CommandSchema.parse(cmd)).toEqual(cmd);
  });

  it("round-trips untargeted PlayCard", () => {
    const cmd = {
      type: "PlayCard" as const,
      playerId: "p1",
      instanceId: "p1-4",
      boardIndex: 0,
    };
    expect(CommandSchema.parse(cmd)).toEqual(cmd);
  });

  it("round-trips targeted PlayCard", () => {
    const cmd = {
      type: "PlayCard" as const,
      playerId: "p1",
      instanceId: "p1-4",
      target: HERO_TARGET,
    };
    expect(CommandSchema.parse(cmd)).toEqual(cmd);
  });

  it("round-trips Attack", () => {
    const cmd = {
      type: "Attack" as const,
      playerId: "p1",
      attackerInstanceId: "p1-5",
      target: MINION_TARGET,
    };
    expect(CommandSchema.parse(cmd)).toEqual(cmd);
  });

  it("round-trips EndTurn", () => {
    const cmd = { type: "EndTurn" as const, playerId: "p1" };
    expect(CommandSchema.parse(cmd)).toEqual(cmd);
  });

  it("round-trips Concede", () => {
    const cmd = { type: "Concede" as const, playerId: "p1" };
    expect(CommandSchema.parse(cmd)).toEqual(cmd);
  });

  it("rejects Attack missing a required target", () => {
    expect(() =>
      CommandSchema.parse({
        type: "Attack",
        playerId: "p1",
        attackerInstanceId: "p1-5",
      }),
    ).toThrow();
  });

  it("rejects an unknown command type", () => {
    expect(() =>
      CommandSchema.parse({ type: "Surrender", playerId: "p1" }),
    ).toThrow();
  });

  it("round-trips the server-only Timeout command (shape parity with the engine)", () => {
    const cmd = { type: "Timeout" as const, playerId: "p1" };
    expect(CommandSchema.parse(cmd)).toEqual(cmd);
  });

  it("round-trips the server-only Abort command (shape parity with the engine)", () => {
    const cmd = { type: "Abort" as const };
    expect(CommandSchema.parse(cmd)).toEqual(cmd);
  });

  // Finding 14: every inbound command schema is `.strict()` now — an
  // unrecognized extra key (e.g. a stray `matchId` smuggled into the
  // command itself, or a client trying to graft fields from one command
  // shape onto another) must fail to parse rather than be dropped.
  it("rejects a well-known command carrying an extra unrecognized field", () => {
    expect(() =>
      CommandSchema.parse({
        type: "EndTurn",
        playerId: "p1",
        extra: "not allowed",
      }),
    ).toThrow();
  });

  it("rejects a target ref carrying an extra unrecognized field", () => {
    expect(() =>
      TargetRefSchema.parse({
        kind: "hero",
        playerId: "p2",
        extra: "not allowed",
      }),
    ).toThrow();
  });
});
