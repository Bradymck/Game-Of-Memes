import { describe, it, expect } from "vitest";
import { createMatch } from "../../src/engine";
import { replay } from "../../src/sim/replay";
import { hashState } from "../../src/serialize";
import type { Command } from "../../src/types/commands";
import { repeatedDeck } from "../fixtures/content";
import { BIG_MANA_RULESET, P1, P2, makeContext } from "../fixtures/harness";

function baseInput(seed: string) {
  return {
    matchId: "replay-test",
    seed,
    ruleset: BIG_MANA_RULESET,
    players: [
      { id: P1, deck: repeatedDeck("vanilla-2-2") },
      { id: P2, deck: repeatedDeck("vanilla-2-2") },
    ] as [{ id: string; deck: string[] }, { id: string; deck: string[] }],
  };
}

describe("replay", () => {
  it("is a pure fold: same input always produces the same hash and event count", () => {
    const ctx = makeContext();
    const input = baseInput("replay-seed-1");
    const commands: Command[] = [
      { type: "Mulligan", playerId: P1, keepInstanceIds: [] },
      { type: "Mulligan", playerId: P2, keepInstanceIds: [] },
      { type: "EndTurn", playerId: P1 },
      { type: "EndTurn", playerId: P2 },
    ];

    const first = replay(input, commands, ctx);
    const second = replay(input, commands, ctx);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.hash).toBe(second.hash);
      expect(first.events.length).toBe(second.events.length);
      expect(first.hash).toBe(hashState(first.state));
    }
  });

  it("stops at the first illegal command and reports it", () => {
    const ctx = makeContext();
    const input = baseInput("replay-seed-2");
    // The coin flip (who goes first) is decided at createMatch time,
    // independent of mulligan order — determine it directly so the
    // deliberately-illegal command below reliably targets the wrong turn
    // regardless of which seed is used.
    const { state: created } = createMatch(input, ctx);
    const firstPlayer = created.activePlayerId;

    const commands: Command[] = [
      { type: "Mulligan", playerId: P1, keepInstanceIds: [] },
      { type: "Mulligan", playerId: P2, keepInstanceIds: [] },
      { type: "EndTurn", playerId: firstPlayer },
      { type: "EndTurn", playerId: firstPlayer }, // illegal: not their turn anymore
      { type: "EndTurn", playerId: firstPlayer === P1 ? P2 : P1 }, // never reached
    ];

    const result = replay(input, commands, ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failedIndex).toBe(3);
      expect(result.error.code).toBe("NOT_YOUR_TURN");
      expect(result.failedCommand).toEqual(commands[3]);
    }
  });

  it("does not mutate the input command array or createMatchInput", () => {
    const ctx = makeContext();
    const input = baseInput("replay-seed-3");
    const commands: Command[] = [
      { type: "Mulligan", playerId: P1, keepInstanceIds: [] },
      { type: "Mulligan", playerId: P2, keepInstanceIds: [] },
    ];
    const commandsBefore = JSON.stringify(commands);
    const inputBefore = JSON.stringify(input);

    replay(input, commands, ctx);

    expect(JSON.stringify(commands)).toBe(commandsBefore);
    expect(JSON.stringify(input)).toBe(inputBefore);
  });

  it("an empty command list returns createMatch's own state/events with a valid hash", () => {
    const ctx = makeContext();
    const input = baseInput("replay-seed-4");
    const result = replay(input, [], ctx);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.events.length).toBeGreaterThan(0); // at least MatchStarted
      expect(result.hash).toMatch(/^[0-9a-f]{16}$/);
    }
  });

  it("reports INVALID_TARGET without crashing when replaying a legacy log with a hero-targeted freeze/buff spell", () => {
    const ctx = makeContext();
    const input = {
      matchId: "replay-legacy-hero-freeze",
      seed: "replay-seed-legacy",
      ruleset: BIG_MANA_RULESET,
      players: [
        { id: P1, deck: repeatedDeck("spell-freeze-chosen") },
        { id: P2, deck: repeatedDeck("spell-buff-chosen") },
      ] as [{ id: string; deck: string[] }, { id: string; deck: string[] }],
    };
    const { state: created } = createMatch(input, ctx);
    const firstPlayer = created.activePlayerId;
    const secondPlayer = firstPlayer === P1 ? P2 : P1;
    const keepP1 = created.players[P1]!.zones.hand.map((c) => c.instanceId);
    const keepP2 = created.players[P2]!.zones.hand.map((c) => c.instanceId);
    const freezeCardId = created.players[firstPlayer]!.zones.hand[0]!.instanceId;

    const commands: Command[] = [
      { type: "Mulligan", playerId: P1, keepInstanceIds: keepP1 },
      { type: "Mulligan", playerId: P2, keepInstanceIds: keepP2 },
      {
        type: "PlayCard",
        playerId: firstPlayer,
        instanceId: freezeCardId,
        target: { kind: "hero", playerId: secondPlayer },
      },
    ];

    const result = replay(input, commands, ctx);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failedIndex).toBe(2);
      expect(result.error.code).toBe("INVALID_TARGET");
      expect(result.failedCommand).toEqual(commands[2]);
    }
  });
});
