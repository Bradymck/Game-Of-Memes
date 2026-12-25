import { describe, expect, it } from "vitest";
import type { MatchEvent } from "@gom/engine";
import { MatchEventSchema } from "../src/event";

/** One fixture per `MatchEvent` variant — every member of the union gets a
 * round-trip case, matching the exhaustive redaction table in the engine's
 * own `projectEvents.ts`. */
const FIXTURES: MatchEvent[] = [
  {
    type: "MatchStarted",
    matchId: "m1",
    playerIds: ["p1", "p2"],
    firstPlayerId: "p1",
  },
  { type: "TurnStarted", playerId: "p1", turnNumber: 1 },
  {
    type: "CardDrawn",
    playerId: "p1",
    instanceId: "p1-0",
    definitionId: "common-pup",
  },
  { type: "CardDrawn", playerId: "p2", hidden: true },
  {
    type: "CardBurned",
    playerId: "p1",
    instanceId: "p1-9",
    definitionId: "common-pup",
  },
  { type: "FatigueDamage", playerId: "p1", amount: 1, fatigueCounter: 1 },
  {
    type: "CardPlayed",
    playerId: "p1",
    instanceId: "p1-0",
    definitionId: "common-pup",
  },
  {
    type: "MinionSummoned",
    playerId: "p1",
    instanceId: "p1-0",
    definitionId: "common-pup",
    boardIndex: 0,
  },
  {
    type: "AttackDeclared",
    playerId: "p1",
    attackerInstanceId: "p1-0",
    target: { kind: "hero", playerId: "p2" },
  },
  {
    type: "DamageDealt",
    sourceInstanceId: "p1-0",
    targetInstanceId: null,
    targetPlayerId: "p2",
    amount: 2,
    absorbedByDivineShield: false,
  },
  {
    type: "HealApplied",
    targetInstanceId: null,
    targetPlayerId: "p1",
    amount: 3,
  },
  {
    type: "MinionDied",
    playerId: "p1",
    instanceId: "p1-0",
    definitionId: "common-pup",
  },
  {
    type: "DeathrattleTriggered",
    instanceId: "p1-0",
    definitionId: "common-pup",
  },
  { type: "BuffApplied", instanceId: "p1-0", attackDelta: 1, healthDelta: 1 },
  { type: "KeywordGranted", instanceId: "p1-0", keyword: "Taunt" },
  { type: "Silenced", instanceId: "p1-0" },
  { type: "Frozen", instanceId: "p1-0" },
  {
    type: "ArtifactDestroyed",
    playerId: "p1",
    instanceId: "p1-0",
    definitionId: "common-buckler",
  },
  { type: "MatchEnded", reason: "hero_death", winnerId: "p1" },
  { type: "MatchEnded", reason: "concede", winnerId: "p2" },
  { type: "MatchEnded", reason: "timeout", winnerId: "p2" },
  { type: "MatchEnded", reason: "aborted", winnerId: null },
];

describe("MatchEventSchema", () => {
  it.each(FIXTURES.map((event) => [event.type, event] as const))(
    "round-trips %s",
    (_label, event) => {
      expect(MatchEventSchema.parse(event)).toEqual(event);
    },
  );

  it("rejects an unknown event type", () => {
    expect(() =>
      MatchEventSchema.parse({ type: "Explosion", playerId: "p1" }),
    ).toThrow();
  });

  it("rejects a MatchEnded with an invalid reason", () => {
    expect(() =>
      MatchEventSchema.parse({
        type: "MatchEnded",
        reason: "rage_quit",
        winnerId: null,
      }),
    ).toThrow();
  });
});
