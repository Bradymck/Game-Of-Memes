import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { applyCommand, createMatch, legalCommands } from "../src/engine";
import { view } from "../src/view";
import { isLegalFromView } from "../src/isLegalFromView";
import { DEFAULT_RULESET } from "../src/constants";
import { cycledDeck, repeatedDeck, TEST_DEFINITIONS } from "./fixtures/content";
import {
  BIG_MANA_RULESET,
  P1,
  P2,
  freshMainPhaseMatch,
  freshMatch,
  handInstanceIdFor,
  makeContext,
  setUpOneMinionEach,
} from "./fixtures/harness";

describe("isLegalFromView: basic per-command-type agreement", () => {
  it("EndTurn: legal on your turn, illegal on the opponent's turn", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const p1View = view(state, P1, ctx);
    expect(isLegalFromView(p1View, { type: "EndTurn", playerId: P1 })).toBe(
      true,
    );

    const p2View = view(state, P2, ctx);
    const result = isLegalFromView(p2View, { type: "EndTurn", playerId: P2 });
    expect(result).not.toBe(true);
    if (result !== true) expect(result.code).toBe("NOT_YOUR_TURN");
  });

  it("Concede: always legal while the match is live", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const p2View = view(state, P2, ctx);
    expect(isLegalFromView(p2View, { type: "Concede", playerId: P2 })).toBe(
      true,
    );
  });

  it("Concede: illegal once the match is over", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const result = applyCommand(state, { type: "Concede", playerId: P1 }, ctx);
    if (!result.ok) throw new Error("setup failed");
    const p1View = view(result.state, P1, ctx);
    const legality = isLegalFromView(p1View, {
      type: "Concede",
      playerId: P1,
    });
    expect(legality).not.toBe(true);
    if (legality !== true) expect(legality.code).toBe("MATCH_OVER");
  });

  it("PlayCard: agrees with applyCommand on mana-affordability", () => {
    const { ctx, state } = freshMainPhaseMatch({
      deckP1: repeatedDeck("vanilla-2-2"),
    });
    const instanceId = handInstanceIdFor(state, P1, "vanilla-2-2");
    const command = {
      type: "PlayCard" as const,
      playerId: P1,
      instanceId,
    };

    const serverResult = applyCommand(state, command, ctx);
    const p1View = view(state, P1, ctx);
    const clientResult = isLegalFromView(p1View, command);

    expect(serverResult.ok).toBe(false);
    expect(clientResult).not.toBe(true);
  });

  it("PlayCard: agrees with applyCommand when affordable", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("vanilla-2-2"),
    });
    const instanceId = handInstanceIdFor(state, P1, "vanilla-2-2");
    const command = {
      type: "PlayCard" as const,
      playerId: P1,
      instanceId,
    };

    const serverResult = applyCommand(state, command, ctx);
    const p1View = view(state, P1, ctx);
    const clientResult = isLegalFromView(p1View, command);

    expect(serverResult.ok).toBe(true);
    expect(clientResult).toBe(true);
  });

  it("PlayCard: MISSING_TARGET matches exactly", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-deal-3-chosen"),
    });
    const instanceId = handInstanceIdFor(state, P1, "spell-deal-3-chosen");
    const command = {
      type: "PlayCard" as const,
      playerId: P1,
      instanceId,
    };

    const serverResult = applyCommand(state, command, ctx);
    const p1View = view(state, P1, ctx);
    const clientResult = isLegalFromView(p1View, command);

    expect(serverResult).toMatchObject({
      ok: false,
      error: { code: "MISSING_TARGET" },
    });
    expect(clientResult).not.toBe(true);
    if (clientResult !== true) expect(clientResult.code).toBe("MISSING_TARGET");
  });

  it("PlayCard: INVALID_TARGET matches exactly for a nonexistent instance", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-deal-3-chosen"),
    });
    const instanceId = handInstanceIdFor(state, P1, "spell-deal-3-chosen");
    const command = {
      type: "PlayCard" as const,
      playerId: P1,
      instanceId,
      target: { kind: "minion" as const, instanceId: "does-not-exist" },
    };

    const serverResult = applyCommand(state, command, ctx);
    const p1View = view(state, P1, ctx);
    const clientResult = isLegalFromView(p1View, command);

    expect(serverResult).toMatchObject({
      ok: false,
      error: { code: "INVALID_TARGET" },
    });
    expect(clientResult).not.toBe(true);
    if (clientResult !== true) expect(clientResult.code).toBe("INVALID_TARGET");
  });

  it("PlayCard: legal with a real chosen target", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("spell-deal-3-chosen"),
    });
    const instanceId = handInstanceIdFor(state, P1, "spell-deal-3-chosen");
    const command = {
      type: "PlayCard" as const,
      playerId: P1,
      instanceId,
      target: { kind: "hero" as const, playerId: P2 },
    };

    const serverResult = applyCommand(state, command, ctx);
    const p1View = view(state, P1, ctx);
    const clientResult = isLegalFromView(p1View, command);

    expect(serverResult.ok).toBe(true);
    expect(clientResult).toBe(true);
  });

  it("PlayCard: rejects hero targets for minion-only spells and battlecries even when a minion is on board", () => {
    for (const defId of [
      "spell-freeze-chosen",
      "spell-buff-chosen",
      "battlecry-buff-chosen",
    ]) {
      const { ctx, state } = freshMainPhaseMatch({
        ruleset: BIG_MANA_RULESET,
        deckP1: cycledDeck([defId, "vanilla-2-2"]),
      });
      const minionId = handInstanceIdFor(state, P1, "vanilla-2-2");
      const playedMinion = applyCommand(
        state,
        { type: "PlayCard", playerId: P1, instanceId: minionId },
        ctx,
      );
      if (!playedMinion.ok) throw new Error("setup failed");

      const spellId = handInstanceIdFor(playedMinion.state, P1, defId);
      const p1View = view(playedMinion.state, P1, ctx);

      const heroCmd = {
        type: "PlayCard" as const,
        playerId: P1,
        instanceId: spellId,
        target: { kind: "hero" as const, playerId: P2 },
      };
      const serverHero = applyCommand(playedMinion.state, heroCmd, ctx);
      const clientHero = isLegalFromView(p1View, heroCmd);
      expect(serverHero).toMatchObject({
        ok: false,
        error: { code: "INVALID_TARGET" },
      });
      expect(clientHero).not.toBe(true);
      if (clientHero !== true) expect(clientHero.code).toBe("INVALID_TARGET");

      const minionCmd = {
        type: "PlayCard" as const,
        playerId: P1,
        instanceId: spellId,
        target: { kind: "minion" as const, instanceId: minionId },
      };
      expect(applyCommand(playedMinion.state, minionCmd, ctx).ok).toBe(true);
      expect(isLegalFromView(p1View, minionCmd)).toBe(true);
    }
  });

  it("Attack: agrees on attacker-cannot-act and Taunt restriction", () => {
    const { ctx, state } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: repeatedDeck("vanilla-2-2"),
      deckP2: repeatedDeck("taunt-2-3"),
    });
    const { state: bothPlayed, p1InstanceId } = setUpOneMinionEach(ctx, state);
    const p1View = view(bothPlayed, P1, ctx);

    // Taunt forces attacking the taunt minion, not the hero.
    const heroAttack = {
      type: "Attack" as const,
      playerId: P1,
      attackerInstanceId: p1InstanceId,
      target: { kind: "hero" as const, playerId: P2 },
    };
    const serverHero = applyCommand(bothPlayed, heroAttack, ctx);
    const clientHero = isLegalFromView(p1View, heroAttack);
    expect(serverHero.ok).toBe(false);
    expect(clientHero).not.toBe(true);
    if (clientHero !== true) expect(clientHero.code).toBe("TAUNT_ACTIVE");

    const tauntId = bothPlayed.players[P2]!.zones.board[0]!.instanceId;
    const tauntAttack = {
      type: "Attack" as const,
      playerId: P1,
      attackerInstanceId: p1InstanceId,
      target: { kind: "minion" as const, instanceId: tauntId },
    };
    const serverTaunt = applyCommand(bothPlayed, tauntAttack, ctx);
    const clientTaunt = isLegalFromView(p1View, tauntAttack);
    expect(serverTaunt.ok).toBe(true);
    expect(clientTaunt).toBe(true);
  });

  it("Mulligan: agrees on ALREADY_MULLIGANED", () => {
    // Use a pre-main match: P1 mulligans once (phase stays "mulligan" since
    // P2 hasn't gone yet), then a second attempt must be rejected as
    // ALREADY_MULLIGANED rather than WRONG_PHASE.
    const { ctx, state } = freshMatch();
    const first = applyCommand(
      state,
      { type: "Mulligan", playerId: P1, keepInstanceIds: [] },
      ctx,
    );
    if (!first.ok) throw new Error("setup failed");
    expect(first.state.phase).toBe("mulligan");

    const p1View = view(first.state, P1, ctx);
    const command = {
      type: "Mulligan" as const,
      playerId: P1,
      keepInstanceIds: [],
    };
    const serverResult = applyCommand(first.state, command, ctx);
    const clientResult = isLegalFromView(p1View, command);
    expect(serverResult).toMatchObject({
      ok: false,
      error: { code: "ALREADY_MULLIGANED" },
    });
    expect(clientResult).not.toBe(true);
    if (clientResult !== true) {
      expect(clientResult.code).toBe("ALREADY_MULLIGANED");
    }
  });

  it("defers (returns true) for a command authored by the opponent", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const p1View = view(state, P1, ctx);
    expect(isLegalFromView(p1View, { type: "EndTurn", playerId: P2 })).toBe(
      true,
    );
  });

  it("UNKNOWN_PLAYER for a playerId that isn't in the match", () => {
    const { ctx, state } = freshMainPhaseMatch();
    const p1View = view(state, P1, ctx);
    const result = isLegalFromView(p1View, {
      type: "EndTurn",
      playerId: "not-a-real-player",
    });
    expect(result).not.toBe(true);
    if (result !== true) expect(result.code).toBe("UNKNOWN_PLAYER");
  });
});

/** A command from the legal pool, mutated to reference a nonexistent
 * instanceId — always illegal for a visible reason (`CARD_NOT_IN_HAND` /
 * `ATTACKER_NOT_FOUND`), never for a hidden one. Used to make sure the
 * agreement corpus below actually exercises the "illegal" side too, not
 * just legal commands (which `legalCommands` can only ever produce). */
function mutateToIllegal(
  command: ReturnType<typeof legalCommands>[number],
): typeof command | undefined {
  if (command.type === "PlayCard") {
    return { ...command, instanceId: "does-not-exist" };
  }
  if (command.type === "Attack") {
    return { ...command, attackerInstanceId: "does-not-exist" };
  }
  return undefined;
}

describe("isLegalFromView: agreement corpus over random legal + mutated-illegal commands", () => {
  it("never disagrees with applyCommand's legal/illegal boolean for the acting player's own commands", () => {
    const ctx = makeContext();
    const defIds = TEST_DEFINITIONS.map((d) => d.id);

    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }),
        fc.array(fc.nat(1000), { minLength: 5, maxLength: 40 }),
        (seed, picks) => {
          const { state: initial } = createMatch(
            {
              matchId: "legality-corpus",
              seed,
              players: [
                { id: P1, deck: cycledDeck(defIds, DEFAULT_RULESET.deckSize) },
                { id: P2, deck: cycledDeck(defIds, DEFAULT_RULESET.deckSize) },
              ],
            },
            ctx,
          );

          let state = initial;
          for (const pick of picks) {
            if (state.phase === "gameOver") break;

            const p1Pool = legalCommands(state, P1, ctx);
            const p2Pool = legalCommands(state, P2, ctx);
            const pool = [...p1Pool, ...p2Pool];
            if (pool.length === 0) break;

            const command = pool[pick % pool.length]!;

            // Legal side: every command legalCommands offers must also be
            // accepted from that player's own view.
            const actorView = view(state, command.playerId, ctx);
            const clientResult = isLegalFromView(actorView, command);
            expect(clientResult).toBe(true);

            // Illegal side: a mutated (nonexistent-instance) variant of the
            // same command must be rejected by BOTH applyCommand and
            // isLegalFromView, in agreement.
            const mutated = mutateToIllegal(command);
            if (mutated) {
              const mutatedServer = applyCommand(state, mutated, ctx);
              const mutatedClient = isLegalFromView(actorView, mutated);
              expect(mutatedServer.ok).toBe(false);
              expect(mutatedClient).not.toBe(true);
            }

            const serverResult = applyCommand(state, command, ctx);
            expect(serverResult.ok).toBe(true);
            if (serverResult.ok) state = serverResult.state;
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
