import { describe, it, expect } from "vitest";
import { applyCommand } from "../src/engine";
import { legalCommands } from "../src/engine";
import { repeatedDeck } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  handInstanceIdFor,
} from "./fixtures/harness";

describe("Spell target validation", () => {
  it("MISSING_TARGET when a Spell whose battlecry needs a target gets none", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-deal-3-chosen"),
    });
    const instanceId = handInstanceIdFor(state, P1, "spell-deal-3-chosen");
    const result = applyCommand(
      state,
      { type: "PlayCard", playerId: P1, instanceId },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "MISSING_TARGET" },
    });
  });

  it("INVALID_TARGET when the supplied target doesn't exist", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-deal-3-chosen"),
    });
    const instanceId = handInstanceIdFor(state, P1, "spell-deal-3-chosen");
    const result = applyCommand(
      state,
      {
        type: "PlayCard",
        playerId: P1,
        instanceId,
        target: { kind: "minion", instanceId: "does-not-exist" },
      },
      ctx,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "INVALID_TARGET" },
    });
  });

  it("resolves normally with a valid target", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-deal-3-chosen"),
    });
    const instanceId = handInstanceIdFor(state, P1, "spell-deal-3-chosen");
    const result = applyCommand(
      state,
      {
        type: "PlayCard",
        playerId: P1,
        instanceId,
        target: { kind: "hero", playerId: P2 },
      },
      ctx,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.players[P2]!.heroHealth).toBe(27);
    expect(
      result.state.players[P1]!.zones.graveyard.some(
        (c) => c.instanceId === instanceId,
      ),
    ).toBe(true);
  });

  it("legalCommands enumerates one PlayCard variant per valid target for a targeted Spell", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-deal-3-chosen"),
    });
    const instanceId = handInstanceIdFor(state, P1, "spell-deal-3-chosen");
    const commands = legalCommands(state, P1, ctx).filter(
      (c) => c.type === "PlayCard" && c.instanceId === instanceId,
    );
    // Both heroes, no minions on either board yet.
    expect(commands).toHaveLength(2);
    for (const c of commands) {
      const result = applyCommand(state, c, ctx);
      expect(result.ok).toBe(true);
    }
  });

  it("an untargeted Spell/Creature enumerates exactly one PlayCard variant", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-draw-2-self"),
    });
    const instanceId = handInstanceIdFor(state, P1, "spell-draw-2-self");
    const commands = legalCommands(state, P1, ctx).filter(
      (c) => c.type === "PlayCard" && c.instanceId === instanceId,
    );
    expect(commands).toHaveLength(1);
    expect((commands[0] as { target?: unknown }).target).toBeUndefined();
  });
});
