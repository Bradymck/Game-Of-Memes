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

  it("PlayCard(Artifact) sweeps a minion that only survives because of the aura it displaces", () => {
    // Reviewer's repro: equip an aura Artifact (+0/+2), damage a 1/1 to
    // damageTaken 2 (alive only because of the aura), then play a plain
    // Artifact that replaces it. `playArtifact`'s own docstring claims it
    // runs a death sweep right after displacing the old Artifact — before
    // this fix it never actually did, so the minion stayed on the board
    // at effective health -1.
    const { ctx, state: mainState } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: cycledDeck([
        "vanilla-1-1",
        "artifact-aura-plus0-plus2",
        "artifact-plain-2dur",
      ]),
    });

    // Guarantee all three needed cards are in P1's hand regardless of
    // shuffle outcome — pull one instance of each straight out of the
    // deck (a 3-way cycled 30-card deck is guaranteed to contain all
    // three). This is test setup, not the mechanic under test — the same
    // direct-state-manipulation style `__tests__/turnsAndFatigue.test.ts`'s
    // "Frozen" test already uses for its own setup.
    const deckBefore = mainState.players[P1]!.zones.deck;
    const needed = [
      "vanilla-1-1",
      "artifact-aura-plus0-plus2",
      "artifact-plain-2dur",
    ].map((definitionId) =>
      deckBefore.find((c) => c.definitionId === definitionId)!,
    );
    const neededIds = new Set(needed.map((c) => c.instanceId));
    const state = {
      ...mainState,
      players: {
        ...mainState.players,
        [P1]: {
          ...mainState.players[P1]!,
          zones: {
            ...mainState.players[P1]!.zones,
            hand: [...mainState.players[P1]!.zones.hand, ...needed],
            deck: deckBefore.filter((c) => !neededIds.has(c.instanceId)),
          },
        },
      },
    };

    const minion = playCardByDefinition(ctx, state, P1, "vanilla-1-1");
    const withAura = playCardByDefinition(
      ctx,
      minion.state,
      P1,
      "artifact-aura-plus0-plus2",
    );

    // 1/1 base, +0/+2 aura -> effective 1/3. Exactly 2 damage leaves it at
    // 1 effective health while the aura holds — alive, matching the repro.
    const damaged = resolveEffects(
      withAura.state,
      [
        {
          effect: {
            kind: "dealDamage",
            selector: { kind: "chosen" },
            amount: 2,
          },
          sourceInstanceId: "n/a",
          controllerId: P2,
          chosenTarget: { kind: "minion", instanceId: minion.instanceId },
        },
      ],
      ctx,
    ).state;
    expect(getEffectiveHealth(damaged, minion.instanceId, ctx)).toBe(1);
    expect(
      damaged.players[P1]!.zones.board.some(
        (c) => c.instanceId === minion.instanceId,
      ),
    ).toBe(true);

    // Replace the aura Artifact with a plain one via a real PlayCard
    // command — the exact code path (`engine.ts`'s "PlayCard" case ->
    // `playArtifact`) the finding says never swept.
    const evicted = playCardByDefinition(
      ctx,
      damaged,
      P1,
      "artifact-plain-2dur",
    );

    expect(
      evicted.state.players[P1]!.zones.board.some(
        (c) => c.instanceId === minion.instanceId,
      ),
    ).toBe(false);
    expect(
      evicted.state.players[P1]!.zones.graveyard.some(
        (c) => c.instanceId === minion.instanceId,
      ),
    ).toBe(true);
    expect(evicted.events).toContainEqual({
      type: "MinionDied",
      playerId: P1,
      instanceId: minion.instanceId,
      definitionId: "vanilla-1-1",
    });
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
