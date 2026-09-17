import { describe, it, expect } from "vitest";
import { resolveEffects } from "../src/effects/resolveQueue";
import {
  getEffectiveAttack,
  getEffectiveHealth,
  getEffectiveMaxHealth,
} from "../src/effects/auras";
import { repeatedDeck, cycledDeck } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  playCardByDefinition,
} from "./fixtures/harness";

describe("auras", () => {
  it("getEffectiveStats includes a live ally aura's contribution, never stored on the instance", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: cycledDeck(["aura-plus0-plus2-self", "vanilla-2-2"]),
    });
    const source = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "aura-plus0-plus2-self",
    );
    const ally = playCardByDefinition(ctx, source.state, P1, "vanilla-2-2");

    const allyCard = ally.state.players[P1]!.zones.board.find(
      (c) => c.instanceId === ally.instanceId,
    )!;
    expect(allyCard.permanentHealthBuff).toBe(0); // never stored
    expect(getEffectiveMaxHealth(ally.state, ally.instanceId, ctx)).toBe(4); // 2 base + 2 aura
    expect(getEffectiveAttack(ally.state, ally.instanceId, ctx)).toBe(2); // aura is +0 attack
  });

  it("aura source leaving the board drops recipients back to base stats", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: cycledDeck(["aura-plus0-plus2-self", "vanilla-2-2"]),
    });
    const source = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "aura-plus0-plus2-self",
    );
    const ally = playCardByDefinition(ctx, source.state, P1, "vanilla-2-2");

    const removed = resolveEffects(
      ally.state,
      [
        {
          effect: { kind: "destroy", selector: { kind: "chosen" } },
          sourceInstanceId: "n/a",
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId: source.instanceId },
        },
      ],
      ctx,
    );
    expect(getEffectiveMaxHealth(removed.state, ally.instanceId, ctx)).toBe(2); // back to base
  });

  it("aura removal that drops a minion's effective health to or below its damage taken kills it in the same sweep", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: cycledDeck(["aura-plus0-plus2-self", "m-a1-h3"]),
    });
    const source = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "aura-plus0-plus2-self",
    );
    const ally = playCardByDefinition(ctx, source.state, P1, "m-a1-h3"); // base 1/3

    // Damage the ally for 4 while the aura is up: effective max health is
    // 3 + 2 = 5, so 4 damage leaves it on 1 effective health — alive.
    const damaged = resolveEffects(
      ally.state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 4,
          },
          sourceInstanceId: "n/a",
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId: ally.instanceId },
        },
      ],
      ctx,
    ).state;
    expect(getEffectiveHealth(damaged, ally.instanceId, ctx)).toBe(1);
    expect(
      damaged.players[P1]!.zones.board.some(
        (c) => c.instanceId === ally.instanceId,
      ),
    ).toBe(true);

    // Now destroy the aura source. Effective max health for the ally drops
    // back to 3 (base), which is below its 4 damage taken — it must die in
    // the SAME sweep that processes the aura source's own death.
    const result = resolveEffects(
      damaged,
      [
        {
          effect: { kind: "destroy", selector: { kind: "chosen" } },
          sourceInstanceId: "n/a",
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId: source.instanceId },
        },
      ],
      ctx,
    );

    expect(result.state.players[P1]!.zones.board).toHaveLength(0);
    const deadIds = result.events
      .filter((e) => e.type === "MinionDied")
      .map((e) => (e as { instanceId: string }).instanceId);
    expect(deadIds).toContain(source.instanceId);
    expect(deadIds).toContain(ally.instanceId);
    // Source's own death is swept before the cascade it causes is detected.
    expect(deadIds.indexOf(source.instanceId)).toBeLessThan(
      deadIds.indexOf(ally.instanceId),
    );
  });

  it("an equipped Artifact's aura reaches the board the same way a minion's does", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: cycledDeck(["artifact-anthem-plus1-plus1", "vanilla-2-2"]),
    });
    const minion = playCardByDefinition(ctx, mainState, P1, "vanilla-2-2");
    const withArtifact = playCardByDefinition(
      ctx,
      minion.state,
      P1,
      "artifact-anthem-plus1-plus1",
    );

    expect(withArtifact.state.players[P1]!.artifact?.definitionId).toBe(
      "artifact-anthem-plus1-plus1",
    );
    expect(getEffectiveAttack(withArtifact.state, minion.instanceId, ctx)).toBe(
      3,
    );
    expect(
      getEffectiveMaxHealth(withArtifact.state, minion.instanceId, ctx),
    ).toBe(3);
  });
});

describe("artifact slot", () => {
  it("playing a second Artifact replaces the first, which goes to the graveyard with ArtifactDestroyed", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: cycledDeck([
        "artifact-plain-2dur",
        "artifact-anthem-plus1-plus1",
      ]),
    });
    const first = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "artifact-plain-2dur",
    );
    expect(first.state.players[P1]!.artifact?.instanceId).toBe(
      first.instanceId,
    );

    const second = playCardByDefinition(
      ctx,
      first.state,
      P1,
      "artifact-anthem-plus1-plus1",
    );
    expect(second.state.players[P1]!.artifact?.instanceId).toBe(
      second.instanceId,
    );
    expect(second.state.players[P1]!.artifact?.durabilityRemaining).toBe(3);
    expect(
      second.state.players[P1]!.zones.graveyard.some(
        (c) => c.instanceId === first.instanceId,
      ),
    ).toBe(true);
    expect(second.events).toContainEqual({
      type: "ArtifactDestroyed",
      playerId: P1,
      instanceId: first.instanceId,
      definitionId: "artifact-plain-2dur",
    });
  });

  it("Artifact durability decrements at the controller's own turnEnd and destroys it at 0", () => {
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("artifact-plain-2dur"),
    });
    const played = playCardByDefinition(
      ctx,
      mainState,
      P1,
      "artifact-plain-2dur",
    );
    expect(played.state.players[P1]!.artifact?.durabilityRemaining).toBe(2);

    // P1 ending their own turn 1 fires P1's own turnEnd tick: 2 -> 1.
    const afterTurn1 = requireEndTurn(played.state, P1, ctx);
    expect(afterTurn1.state.players[P1]!.artifact?.durabilityRemaining).toBe(1);

    const afterTurn2 = requireEndTurn(afterTurn1.state, P2, ctx);
    expect(afterTurn2.state.players[P1]!.artifact?.durabilityRemaining).toBe(1); // P2's turnEnd doesn't touch it

    // P1 ending turn 3 ticks 1 -> 0 -> destroyed by the sweep, right here.
    const afterTurn3 = requireEndTurn(afterTurn2.state, P1, ctx);
    expect(afterTurn3.state.players[P1]!.artifact).toBeNull();
    expect(
      afterTurn3.state.players[P1]!.zones.graveyard.some(
        (c) => c.instanceId === played.instanceId,
      ),
    ).toBe(true);
    expect(afterTurn3.events.some((e) => e.type === "ArtifactDestroyed")).toBe(
      true,
    );
  });
});

// Small local helper: run EndTurn and unwrap, throwing (a test-setup bug,
// not a test case) on rejection.
import { applyCommand } from "../src/engine";
import type { ApplyCommandResult } from "../src/engine";
import type { MatchState, PlayerId } from "../src/types/state";
import type { EngineContext } from "../src/types/cards";

function requireEndTurn(
  state: MatchState,
  playerId: PlayerId,
  ctx: EngineContext,
): Extract<ApplyCommandResult, { ok: true }> {
  const result = applyCommand(state, { type: "EndTurn", playerId }, ctx);
  if (!result.ok)
    throw new Error(`EndTurn(${playerId}) failed: ${result.error.message}`);
  return result;
}
