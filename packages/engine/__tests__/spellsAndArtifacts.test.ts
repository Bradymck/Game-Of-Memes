import { describe, it, expect } from "vitest";
import { applyCommand } from "../src/engine";
import { legalCommands } from "../src/engine";
import { cycledDeck, repeatedDeck } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  handInstanceIdFor,
  playCardByDefinition,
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

  it.each([
    "spell-freeze-chosen",
    "spell-buff-chosen",
    "spell-destroy-chosen",
    "spell-silence-chosen",
    "spell-grant-taunt-chosen",
    "spell-freeze-and-draw-chosen",
    "battlecry-buff-chosen",
    "battlecry-freeze-chosen",
  ])(
    "%s rejects hero targets, has no legal plays on an empty board, and only targets minions when present",
    (defId) => {
      const { ctx, state: emptyBoard } = freshMainPhaseMatch({
        ruleset: BIG_MANA_RULESET,
        deckP1: cycledDeck([defId, "vanilla-2-2"]),
      });
      const instanceId = handInstanceIdFor(emptyBoard, P1, defId);

      // Hero targets are illegal on an empty board.
      for (const heroId of [P1, P2]) {
        const res = applyCommand(
          emptyBoard,
          {
            type: "PlayCard",
            playerId: P1,
            instanceId,
            target: { kind: "hero", playerId: heroId },
          },
          ctx,
        );
        expect(res).toMatchObject({
          ok: false,
          error: { code: "INVALID_TARGET" },
        });
      }

      // With no minions on either board, the card has zero legal plays.
      const emptyLegal = legalCommands(emptyBoard, P1, ctx).filter(
        (c) => c.type === "PlayCard" && c.instanceId === instanceId,
      );
      expect(emptyLegal).toHaveLength(0);

      // Summon one minion: now legalCommands offers ONLY that minion (no heroes).
      const summoned = playCardByDefinition(ctx, emptyBoard, P1, "vanilla-2-2");
      const withMinionLegal = legalCommands(summoned.state, P1, ctx).filter(
        (c) => c.type === "PlayCard" && c.instanceId === instanceId,
      );
      expect(withMinionLegal).toHaveLength(1);
      expect(withMinionLegal[0]).toMatchObject({
        type: "PlayCard",
        instanceId,
        target: { kind: "minion", instanceId: summoned.instanceId },
      });

      // Hero targets remain illegal even when a minion is on the board.
      const heroWithMinion = applyCommand(
        summoned.state,
        {
          type: "PlayCard",
          playerId: P1,
          instanceId,
          target: { kind: "hero", playerId: P2 },
        },
        ctx,
      );
      expect(heroWithMinion).toMatchObject({
        ok: false,
        error: { code: "INVALID_TARGET" },
      });

      // Targeting the minion succeeds.
      const minionResult = applyCommand(
        summoned.state,
        withMinionLegal[0]!,
        ctx,
      );
      expect(minionResult.ok).toBe(true);
    },
  );

  it("keeps hero targets legal when at least one chosen effect acts on heroes (damage, heal, or damage+freeze sequence)", () => {
    for (const defId of [
      "spell-deal-3-chosen",
      "spell-heal-4-chosen",
      "battlecry-deal-2-chosen",
      "spell-damage-and-freeze-chosen",
    ]) {
      const { ctx, state } = freshMainPhaseMatch({
        ruleset: BIG_MANA_RULESET,
        deckP1: repeatedDeck(defId),
      });
      const instanceId = handInstanceIdFor(state, P1, defId);
      const variants = legalCommands(state, P1, ctx).filter(
        (c) => c.type === "PlayCard" && c.instanceId === instanceId,
      );
      expect(variants).toHaveLength(2);
      const hitHero = applyCommand(
        state,
        {
          type: "PlayCard",
          playerId: P1,
          instanceId,
          target: { kind: "hero", playerId: P2 },
        },
        ctx,
      );
      expect(hitHero.ok).toBe(true);
    }
  });
});
