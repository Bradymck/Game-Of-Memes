import { describe, expect, it } from "vitest";
import { createRng, isLegalFromView } from "@gom/engine";
import { buildCandidates } from "../src/candidates";
import { getPolicy } from "../src/index";
import { createEasyPolicy } from "../src/difficulties/easy";
import { createNormalPolicy } from "../src/difficulties/normal";
import { createHardPolicy } from "../src/difficulties/hard";
import {
  BIG_MANA_RULESET,
  cycledDeck,
  driveMatchWithPolicies,
  driveRandomLegalStates,
  freshMainPhaseMatch,
  handInstanceIdFor,
  makeHandCard,
  makeMinion,
  makeView,
  makeContext,
  must,
  P1,
  P2,
  viewOf,
} from "./fixtures";

/**
 * Ports the intent of `apps/web/lib/__tests__/aiOpponent.test.ts` (17
 * cases) onto `packages/ai`'s `buildCandidates`/`AIPolicy` architecture.
 * `getSimpleAIActions` (the reference file's 18th, un-ported function) has
 * no analog here — stage 4 only specifies easy/normal/hard — so its one
 * test is replaced by the two structural invariants stage 4 explicitly
 * calls for instead: `buildCandidates` never offers something
 * `isLegalFromView` would reject, and no policy ever answers with a
 * command outside the list it was given.
 *
 * Statistical cases (skip rate, face/trade ratios) run 200 seeded
 * iterations each with fixed rng seeds, so they're deterministic runs of a
 * genuinely random process, not flaky wall-clock-seeded ones.
 */

const STAT_ITERATIONS = 200;

describe("buildCandidates", () => {
  it("includes a PlayCard candidate for an affordable hand card", () => {
    const card = makeHandCard({ instanceId: "h1", canPlay: true });
    const v = makeView({ self: { hand: [card] } });
    const commands = buildCandidates(v);
    const plays = commands.filter((c) => c.type === "PlayCard");
    expect(plays).toHaveLength(1);
    expect(plays[0]).toMatchObject({ instanceId: "h1" });
  });

  it("excludes a PlayCard candidate for a card the view marks not playable (insufficient mana)", () => {
    const card = makeHandCard({ instanceId: "h1", canPlay: false });
    const v = makeView({ self: { hand: [card] } });
    const commands = buildCandidates(v);
    expect(commands.filter((c) => c.type === "PlayCard")).toHaveLength(0);
  });

  it("includes an Attack-hero candidate for a ready minion when the opponent has no board", () => {
    const minion = makeMinion({ instanceId: "m1", canAttack: true });
    const v = makeView({ self: { board: [minion] }, opponent: { board: [] } });
    const commands = buildCandidates(v);
    const attacks = commands.filter((c) => c.type === "Attack");
    expect(attacks).toHaveLength(1);
    expect(attacks[0]).toMatchObject({
      attackerInstanceId: "m1",
      target: { kind: "hero", playerId: v.opponent.id },
    });
  });

  it("excludes Attack candidates for a summoning-sick minion", () => {
    const minion = makeMinion({ instanceId: "m1", canAttack: false });
    const v = makeView({ self: { board: [minion] } });
    const commands = buildCandidates(v);
    expect(commands.filter((c) => c.type === "Attack")).toHaveLength(0);
  });

  it("excludes a PlayCard candidate the view has marked unplayable because the board is full", () => {
    const fullBoard = Array.from({ length: 7 }, () =>
      makeMinion({ canAttack: false }),
    );
    const card = makeHandCard({ instanceId: "h1", canPlay: false });
    const v = makeView({ self: { hand: [card], board: fullBoard } });
    const commands = buildCandidates(v);
    expect(commands.filter((c) => c.type === "PlayCard")).toHaveLength(0);
  });

  it("never yields a command isLegalFromView would reject, across many random real match states", () => {
    const ctx = makeContext();
    for (let seed = 0; seed < 8; seed++) {
      const states = driveRandomLegalStates(ctx, `legality-sweep-${seed}`, 40);
      for (const state of states) {
        for (const playerId of [P1, P2]) {
          if (!state.players[playerId]) continue;
          const v = viewOf(state, playerId, ctx);
          for (const command of buildCandidates(v)) {
            expect(isLegalFromView(v, command)).toBe(true);
          }
        }
      }
    }
  });

  it("never offers hero targets for freeze or buff spells, and aims freeze at an enemy minion instead of a hero", () => {
    // 1. Empty board: neither freeze nor buff has any PlayCard candidate, and
    // no difficulty ever plays Frostbolt/buff at a hero.
    const { ctx, state: emptyBoard } = freshMainPhaseMatch({
      ruleset: BIG_MANA_RULESET,
      deckP1: cycledDeck(["spell-freeze-chosen", "spell-buff-chosen"]),
      deckP2: cycledDeck(["vanilla-2-2"]),
    });
    const emptyView = viewOf(emptyBoard, P1, ctx);
    expect(
      buildCandidates(emptyView).filter((c) => c.type === "PlayCard"),
    ).toHaveLength(0);

    for (const difficulty of ["easy", "normal", "hard"] as const) {
      const policy = getPolicy(difficulty);
      const rng = createRng(`no-hero-freeze-${difficulty}`, 0);
      const cmd = policy(emptyView, buildCandidates(emptyView), rng);
      expect(cmd.type).not.toBe("PlayCard");
    }

    // 2. One own minion + one enemy minion: candidates include ONLY minions
    // (no heroes), and normal/hard aim freeze at the enemy minion and buff at
    // own minion.
    let s = freshMainPhaseMatch({
      ruleset: { ...BIG_MANA_RULESET, deckSize: 6, startingHandSize: 5 },
      deckP1: cycledDeck(
        ["spell-freeze-chosen", "spell-buff-chosen", "vanilla-2-2"],
        6,
      ),
      deckP2: cycledDeck(["vanilla-3-3"], 6),
    }).state;
    const p1MinionId = handInstanceIdFor(s, P1, "vanilla-2-2");
    s = must(s, ctx, { type: "PlayCard", playerId: P1, instanceId: p1MinionId });
    s = must(s, ctx, { type: "EndTurn", playerId: P1 });
    const p2MinionId = handInstanceIdFor(s, P2, "vanilla-3-3");
    s = must(s, ctx, { type: "PlayCard", playerId: P2, instanceId: p2MinionId });
    s = must(s, ctx, { type: "EndTurn", playerId: P2 });

    const withMinionsView = viewOf(s, P1, ctx);
    const candidates = buildCandidates(withMinionsView);
    const freezeId = handInstanceIdFor(s, P1, "spell-freeze-chosen");
    const buffId = handInstanceIdFor(s, P1, "spell-buff-chosen");
    const freezePlays = candidates.filter(
      (c) => c.type === "PlayCard" && c.instanceId === freezeId,
    );
    const buffPlays = candidates.filter(
      (c) => c.type === "PlayCard" && c.instanceId === buffId,
    );
    expect(freezePlays).toHaveLength(2);
    expect(buffPlays).toHaveLength(2);
    for (const cmd of [...freezePlays, ...buffPlays]) {
      expect(cmd.type === "PlayCard" && cmd.target?.kind).toBe("minion");
    }

    // Normal picks the highest-cost card first (freeze = 3 > buff = 2,
    // vanilla-2-2 = 2) and must aim freeze at the ENEMY minion, never own
    // hero or own minion.
    const normalCmd = createNormalPolicy()(
      withMinionsView,
      candidates,
      createRng("freeze-enemy-minion", 0),
    );
    expect(normalCmd).toMatchObject({
      type: "PlayCard",
      instanceId: freezeId,
      target: { kind: "minion", instanceId: p2MinionId },
    });
  });

  describe("no own goals across easy, normal, and hard", () => {
    const ALL_DIFFICULTIES = ["easy", "normal", "hard"] as const;

    it.each(["destroy", "freeze", "silence"] as const)(
      "own creature only: never casts %s on its own minion, skips to next playable card or ends turn",
      (kind) => {
        const harmfulSpell = makeHandCard({
          instanceId: "harmful-spell",
          definitionId: `spell-${kind}`,
          manaCost: 5,
          type: "Spell",
          canPlay: true,
          requiresTarget: true,
          targetScope: "minion",
          battlecryEffectKind: kind,
        });
        const fallbackCreature = makeHandCard({
          instanceId: "fallback-creature",
          definitionId: "vanilla-1-1",
          manaCost: 1,
          type: "Creature",
          canPlay: true,
          requiresTarget: false,
        });
        const ownMinion = makeMinion({
          instanceId: "own-m1",
          ownerId: P1,
          canAttack: false,
        });

        for (const difficulty of ALL_DIFFICULTIES) {
          // Case A: harmful spell + fallback creature -> never casts harmful
          // spell on own minion; normal/hard play fallback creature.
          const viewWithFallback = makeView({
            self: {
              hand: [harmfulSpell, fallbackCreature],
              board: [ownMinion],
            },
            opponent: { board: [] },
          });
          const candidatesWithFallback = buildCandidates(viewWithFallback);
          for (let seed = 0; seed < 10; seed++) {
            const policy = getPolicy(difficulty);
            const cmd = policy(
              viewWithFallback,
              candidatesWithFallback,
              createRng(`own-only-${kind}-${difficulty}-${seed}`, 0),
            );
            expect(
              cmd.type === "PlayCard" && cmd.instanceId === "harmful-spell",
            ).toBe(false);
            if (difficulty !== "easy") {
              expect(cmd).toMatchObject({
                type: "PlayCard",
                instanceId: "fallback-creature",
              });
            }
          }

          // Case B: harmful spell alone -> ends turn immediately without looping.
          const viewAlone = makeView({
            self: { hand: [harmfulSpell], board: [ownMinion] },
            opponent: { board: [] },
          });
          const policy = getPolicy(difficulty);
          const cmd = policy(
            viewAlone,
            buildCandidates(viewAlone),
            createRng(`own-only-alone-${kind}-${difficulty}`, 0),
          );
          expect(cmd.type).toBe("EndTurn");
        }
      },
    );

    it.each(["buff", "grantKeyword"] as const)(
      "player's creature only: never casts %s on an enemy minion, skips to next playable card or ends turn",
      (kind) => {
        const helpfulSpell = makeHandCard({
          instanceId: "helpful-spell",
          definitionId: `spell-${kind}`,
          manaCost: 5,
          type: "Spell",
          canPlay: true,
          requiresTarget: true,
          targetScope: "minion",
          battlecryEffectKind: kind,
        });
        const fallbackCreature = makeHandCard({
          instanceId: "fallback-creature",
          definitionId: "vanilla-1-1",
          manaCost: 1,
          type: "Creature",
          canPlay: true,
          requiresTarget: false,
        });
        const enemyMinion = makeMinion({
          instanceId: "enemy-m1",
          ownerId: P2,
          canAttack: false,
        });

        for (const difficulty of ALL_DIFFICULTIES) {
          const viewWithFallback = makeView({
            self: { hand: [helpfulSpell, fallbackCreature], board: [] },
            opponent: { board: [enemyMinion] },
          });
          const candidatesWithFallback = buildCandidates(viewWithFallback);
          for (let seed = 0; seed < 10; seed++) {
            const policy = getPolicy(difficulty);
            const cmd = policy(
              viewWithFallback,
              candidatesWithFallback,
              createRng(`enemy-only-${kind}-${difficulty}-${seed}`, 0),
            );
            expect(
              cmd.type === "PlayCard" && cmd.instanceId === "helpful-spell",
            ).toBe(false);
            if (difficulty !== "easy") {
              expect(cmd).toMatchObject({
                type: "PlayCard",
                instanceId: "fallback-creature",
              });
            }
          }

          const viewAlone = makeView({
            self: { hand: [helpfulSpell], board: [] },
            opponent: { board: [enemyMinion] },
          });
          const policy = getPolicy(difficulty);
          const cmd = policy(
            viewAlone,
            buildCandidates(viewAlone),
            createRng(`enemy-only-alone-${kind}-${difficulty}`, 0),
          );
          expect(cmd.type).toBe("EndTurn");
        }
      },
    );

    it("frozen enemy creatures only: never wastes freeze on an already-frozen minion across all difficulties", () => {
      const freezeSpell = makeHandCard({
        instanceId: "freeze-spell",
        definitionId: "spell-freeze-chosen",
        manaCost: 3,
        type: "Spell",
        canPlay: true,
        requiresTarget: true,
        targetScope: "minion",
        battlecryEffectKind: "freeze",
      });
      const fallbackCreature = makeHandCard({
        instanceId: "fallback-creature",
        definitionId: "vanilla-1-1",
        manaCost: 1,
        type: "Creature",
        canPlay: true,
        requiresTarget: false,
      });
      const frozenEnemy = makeMinion({
        instanceId: "frozen-enemy",
        ownerId: P2,
        frozen: true,
        canAttack: false,
      });

      for (const difficulty of ALL_DIFFICULTIES) {
        const viewWithFallback = makeView({
          self: { hand: [freezeSpell, fallbackCreature], board: [] },
          opponent: { board: [frozenEnemy] },
        });
        const candidatesWithFallback = buildCandidates(viewWithFallback);
        for (let seed = 0; seed < 10; seed++) {
          const policy = getPolicy(difficulty);
          const cmd = policy(
            viewWithFallback,
            candidatesWithFallback,
            createRng(`frozen-only-${difficulty}-${seed}`, 0),
          );
          expect(
            cmd.type === "PlayCard" && cmd.instanceId === "freeze-spell",
          ).toBe(false);
          if (difficulty !== "easy") {
            expect(cmd).toMatchObject({
              type: "PlayCard",
              instanceId: "fallback-creature",
            });
          }
        }

        const viewAlone = makeView({
          self: { hand: [freezeSpell], board: [] },
          opponent: { board: [frozenEnemy] },
        });
        const cmd = getPolicy(difficulty)(
          viewAlone,
          buildCandidates(viewAlone),
          createRng(`frozen-only-alone-${difficulty}`, 0),
        );
        expect(cmd.type).toBe("EndTurn");
      }
    });

    it("no target at all: skips unplayable targeted spells and ends turn cleanly across all difficulties", () => {
      const noTargetCards = [
        makeHandCard({
          instanceId: "empty-freeze",
          manaCost: 3,
          type: "Spell",
          canPlay: false,
          requiresTarget: true,
          targetScope: "minion",
          battlecryEffectKind: "freeze",
        }),
        makeHandCard({
          instanceId: "empty-buff",
          manaCost: 3,
          type: "Spell",
          canPlay: false,
          requiresTarget: true,
          targetScope: "minion",
          battlecryEffectKind: "buff",
        }),
        makeHandCard({
          instanceId: "empty-destroy",
          manaCost: 5,
          type: "Spell",
          canPlay: false,
          requiresTarget: true,
          targetScope: "minion",
          battlecryEffectKind: "destroy",
        }),
      ];
      const emptyView = makeView({
        self: { hand: noTargetCards, board: [] },
        opponent: { board: [] },
      });
      const candidates = buildCandidates(emptyView);

      for (const difficulty of ALL_DIFFICULTIES) {
        const cmd = getPolicy(difficulty)(
          emptyView,
          candidates,
          createRng(`no-target-${difficulty}`, 0),
        );
        expect(cmd.type).toBe("EndTurn");
      }
    });

    it("dealDamage and heal never target the wrong side even when only wrong-side targets exist in candidates", () => {
      const damageSpell = makeHandCard({
        instanceId: "dmg-spell",
        manaCost: 2,
        type: "Spell",
        canPlay: true,
        requiresTarget: true,
        targetScope: "minion",
        battlecryEffectKind: "dealDamage",
      });
      const healSpell = makeHandCard({
        instanceId: "heal-spell",
        manaCost: 2,
        type: "Spell",
        canPlay: true,
        requiresTarget: true,
        targetScope: "minion",
        battlecryEffectKind: "heal",
      });
      const ownMinion = makeMinion({
        instanceId: "own-m1",
        ownerId: P1,
        canAttack: false,
      });
      const enemyMinion = makeMinion({
        instanceId: "enemy-m1",
        ownerId: P2,
        canAttack: false,
      });

      for (const difficulty of ALL_DIFFICULTIES) {
        const dmgView = makeView({
          self: { hand: [damageSpell], board: [ownMinion] },
          opponent: { board: [] },
        });
        expect(
          getPolicy(difficulty)(
            dmgView,
            buildCandidates(dmgView),
            createRng(`dmg-own-only-${difficulty}`, 0),
          ).type,
        ).toBe("EndTurn");

        const healView = makeView({
          self: { hand: [healSpell], board: [] },
          opponent: { board: [enemyMinion] },
        });
        expect(
          getPolicy(difficulty)(
            healView,
            buildCandidates(healView),
            createRng(`heal-enemy-only-${difficulty}`, 0),
          ).type,
        ).toBe("EndTurn");
      }
    });
  });
});

describe("getPolicy / AIPolicy invariants", () => {
  it("never returns a command outside its own candidate list, for any difficulty, across full real matches", () => {
    const ctx = makeContext();
    for (const difficulty of ["easy", "normal", "hard"] as const) {
      for (let seed = 0; seed < 5; seed++) {
        const aiRng = createRng(`policy-sweep-${difficulty}-${seed}`, 0);
        const result = driveMatchWithPolicies(
          ctx,
          `policy-sweep-match-${difficulty}-${seed}`,
          getPolicy(difficulty),
          getPolicy(difficulty),
          aiRng,
          buildCandidates,
        );
        expect(result.everyCommandWasACandidate).toBe(true);
        expect(result.commandCount).toBeGreaterThan(0);
      }
    }
  });

  it("returns a fresh, independent policy instance on every call (mirror matches don't share skip memory)", () => {
    const a = getPolicy("easy");
    const b = getPolicy("easy");
    expect(a).not.toBe(b);
  });
});

describe("easy difficulty", () => {
  it("sometimes skips playing an affordable card (~30% per card per turn)", () => {
    let totalOffered = 0;
    let totalPlayed = 0;

    for (let seed = 0; seed < STAT_ITERATIONS; seed++) {
      const rng = createRng(`easy-skip-${seed}`, 0);
      const policy = createEasyPolicy();
      const hand = [
        makeHandCard({ instanceId: "h1", manaCost: 1, canPlay: true }),
        makeHandCard({ instanceId: "h2", manaCost: 1, canPlay: true }),
        makeHandCard({ instanceId: "h3", manaCost: 1, canPlay: true }),
      ];
      const played = new Set<string>();
      // Simulate one turn: keep asking the policy until it stops playing
      // cards (an EndTurn/Attack answer), shrinking `hand` as cards are
      // "played" so a played card is never offered again this turn.
      for (let i = 0; i < hand.length; i++) {
        const remaining = hand.filter((c) => !played.has(c.instanceId));
        const v = makeView({ turnNumber: 1, self: { hand: remaining } });
        const command = policy(v, buildCandidates(v), rng);
        if (command.type !== "PlayCard") break;
        played.add(command.instanceId);
      }
      totalOffered += hand.length;
      totalPlayed += played.size;
    }

    const avgPlayed = totalPlayed / STAT_ITERATIONS;
    // 3 cards/turn * 70% keep rate ~= 2.1 average; wide-but-meaningful band.
    expect(avgPlayed).toBeGreaterThan(1.5);
    expect(avgPlayed).toBeLessThan(2.7);
    expect(totalOffered).toBe(3 * STAT_ITERATIONS);
  });

  it("heavily favors face attacks (~90/10 ratio)", () => {
    let faceAttacks = 0;
    let minionAttacks = 0;

    for (let seed = 0; seed < STAT_ITERATIONS; seed++) {
      const rng = createRng(`easy-face-${seed}`, 0);
      const policy = createEasyPolicy();
      const minion = makeMinion({ instanceId: "m1", canAttack: true });
      const enemy = makeMinion({ instanceId: "enemy1" });
      const v = makeView({
        self: { board: [minion] },
        opponent: { board: [enemy] },
      });
      const command = policy(v, buildCandidates(v), rng);
      expect(command.type).toBe("Attack");
      if (command.type === "Attack") {
        if (command.target.kind === "hero") faceAttacks++;
        else minionAttacks++;
      }
    }

    expect(faceAttacks).toBeGreaterThan(150); // > 75%
    expect(minionAttacks).toBeGreaterThan(5);
    expect(minionAttacks).toBeLessThan(50); // < 25%
  });

  it("plays cards in random order, not expensive-first", () => {
    const orders = new Set<string>();

    for (let seed = 0; seed < 50; seed++) {
      const rng = createRng(`easy-order-${seed}`, 0);
      const policy = createEasyPolicy();
      const hand = [
        makeHandCard({ instanceId: "cheap", manaCost: 1, canPlay: true }),
        makeHandCard({ instanceId: "expensive", manaCost: 5, canPlay: true }),
      ];
      const played: string[] = [];
      const remainingIds = new Set(hand.map((c) => c.instanceId));
      for (let i = 0; i < hand.length; i++) {
        const remaining = hand.filter((c) => remainingIds.has(c.instanceId));
        const v = makeView({ self: { hand: remaining } });
        const command = policy(v, buildCandidates(v), rng);
        if (command.type !== "PlayCard") break;
        played.push(command.instanceId);
        remainingIds.delete(command.instanceId);
      }
      if (played.length === 2) orders.add(played.join(","));
    }

    expect(orders.size).toBeGreaterThan(1);
  });
});

describe("normal difficulty", () => {
  it("plays expensive cards first", () => {
    const policy = createNormalPolicy();
    const rng = createRng("normal-expensive-first", 0);
    const hand = [
      makeHandCard({ instanceId: "cheap", manaCost: 1, canPlay: true }),
      makeHandCard({ instanceId: "expensive", manaCost: 3, canPlay: true }),
    ];
    const v1 = makeView({ self: { hand } });
    const first = policy(v1, buildCandidates(v1), rng);
    expect(first).toMatchObject({ type: "PlayCard", instanceId: "expensive" });

    const remaining = hand.filter((c) => c.instanceId !== "expensive");
    const v2 = makeView({ self: { hand: remaining } });
    const second = policy(v2, buildCandidates(v2), rng);
    expect(second).toMatchObject({ type: "PlayCard", instanceId: "cheap" });
  });

  it("uses a 70/30 face/trade ratio", () => {
    let faceAttacks = 0;
    let minionAttacks = 0;

    for (let seed = 0; seed < STAT_ITERATIONS; seed++) {
      const rng = createRng(`normal-face-${seed}`, 0);
      const policy = createNormalPolicy();
      const minion = makeMinion({ instanceId: "m1", canAttack: true });
      const enemy = makeMinion({ instanceId: "enemy1" });
      const v = makeView({
        self: { board: [minion] },
        opponent: { board: [enemy] },
      });
      const command = policy(v, buildCandidates(v), rng);
      if (command.type === "Attack") {
        if (command.target.kind === "hero") faceAttacks++;
        else minionAttacks++;
      }
    }

    const faceFraction = faceAttacks / STAT_ITERATIONS;
    expect(faceFraction).toBeGreaterThan(0.55);
    expect(faceFraction).toBeLessThan(0.85);
    expect(minionAttacks).toBeGreaterThan(0);
  });
});

describe("hard difficulty", () => {
  it("prioritizes killing low-health enemy minions", () => {
    const policy = createHardPolicy();
    const rng = createRng("hard-kill-low-health", 0);
    const attacker = makeMinion({
      instanceId: "m1",
      attack: 3,
      canAttack: true,
    });
    const weak = makeMinion({ instanceId: "weak", attack: 5, health: 2 });
    const strong = makeMinion({ instanceId: "strong", attack: 2, health: 10 });
    const v = makeView({
      self: { board: [attacker] },
      opponent: { board: [weak, strong] },
    });
    const command = policy(v, buildCandidates(v), rng);
    expect(command).toMatchObject({
      type: "Attack",
      target: { kind: "minion", instanceId: "weak" },
    });
  });

  it("prioritizes killing the highest-attack killable target", () => {
    const policy = createHardPolicy();
    const rng = createRng("hard-kill-highest-attack", 0);
    const attacker = makeMinion({
      instanceId: "m1",
      attack: 4,
      canAttack: true,
    });
    const weak1 = makeMinion({ instanceId: "weak1", attack: 1, health: 2 });
    const strong1 = makeMinion({ instanceId: "strong1", attack: 5, health: 3 });
    const v = makeView({
      self: { board: [attacker] },
      opponent: { board: [weak1, strong1] },
    });
    const command = policy(v, buildCandidates(v), rng);
    expect(command).toMatchObject({
      type: "Attack",
      target: { kind: "minion", instanceId: "strong1" },
    });
  });

  it("uses a 50/50 face/trade split when nothing is killable", () => {
    let faceAttacks = 0;
    let minionAttacks = 0;

    for (let seed = 0; seed < STAT_ITERATIONS; seed++) {
      const rng = createRng(`hard-nonlethal-${seed}`, 0);
      const policy = createHardPolicy();
      const attacker = makeMinion({
        instanceId: "m1",
        attack: 2,
        canAttack: true,
      });
      const enemy = makeMinion({ instanceId: "enemy1", attack: 1, health: 10 });
      const v = makeView({
        self: { board: [attacker] },
        opponent: { board: [enemy] },
      });
      const command = policy(v, buildCandidates(v), rng);
      if (command.type === "Attack") {
        if (command.target.kind === "hero") faceAttacks++;
        else minionAttacks++;
      }
    }

    const faceFraction = faceAttacks / STAT_ITERATIONS;
    expect(faceFraction).toBeGreaterThan(0.35);
    expect(faceFraction).toBeLessThan(0.65);

    // The other half of the named 50/50 split — previously computed but
    // never actually asserted.
    const minionFraction = minionAttacks / STAT_ITERATIONS;
    expect(minionFraction).toBeGreaterThan(0.35);
    expect(minionFraction).toBeLessThan(0.65);
  });

  it("always trades into the single highest-attack minion when it can't kill anything", () => {
    let tradeCount = 0;

    for (let seed = 0; seed < 100; seed++) {
      const rng = createRng(`hard-trade-target-${seed}`, 0);
      const policy = createHardPolicy();
      const attacker = makeMinion({
        instanceId: "m1",
        attack: 2,
        canAttack: true,
      });
      const weak = makeMinion({ instanceId: "weak", attack: 2, health: 10 });
      const strong = makeMinion({
        instanceId: "strong",
        attack: 8,
        health: 10,
      });
      const v = makeView({
        self: { board: [attacker] },
        opponent: { board: [weak, strong] },
      });
      const command = policy(v, buildCandidates(v), rng);
      if (command.type === "Attack" && command.target.kind === "minion") {
        tradeCount++;
        expect(command.target.instanceId).toBe("strong");
      }
    }

    expect(tradeCount).toBeGreaterThan(0);
  });
});
