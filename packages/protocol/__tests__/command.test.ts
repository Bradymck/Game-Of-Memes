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
});
