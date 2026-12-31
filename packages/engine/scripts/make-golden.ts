/**
 * Generates `__tests__/golden/*.json` fixtures: `(seed, decks, commands) ->
 * expectedHash/expectedEventCount`, committed and checked by
 * `__tests__/replay.golden.test.ts` on every run — any future engine change
 * that silently alters resolution order, RNG draw count, or event shape
 * will fail a golden fixture's hash instead of going unnoticed.
 *
 * NOT part of `packages/engine`'s shipped library: this is a dev-only
 * generator script (Node `fs`/`path`, run via `tsx`), invoked with
 * `pnpm --filter @gom/engine golden:make`. `packages/engine/src` itself
 * still has zero runtime dependencies and zero platform APIs.
 *
 * Every fixture's command list is produced by sampling `legalCommands`
 * with a seeded `Rng` (never hand-written), so a fixture can never go
 * stale by construction — see `pickCommand`/`runWalk` below. Where a
 * fixture needs to reliably exercise a specific interaction (e.g. a
 * deathrattle chain), that's steered by (a) which content ids are in the
 * deck and (b) a selection BIAS over the always-legal pool (prefer
 * PlayCard, then Attack, then EndTurn) — never by injecting a hand-crafted
 * command that didn't come from `legalCommands`.
 *
 * SCHEMA NOTE: extends the plan's literal `{name, seed, decks, commands,
 * expectedHash, expectedEventCount}` with `matchId` (so regeneration is
 * fully reproducible without guessing what the generator used) and an
 * optional `ruleset` (needed for the "comprehensive" fixture below to
 * reach fatigue and a spell/artifact/deathrattle/aura mix within a bounded
 * step budget — a small `deckSize` empties a deck in a handful of turns
 * instead of ~50+). Fixtures that don't set `ruleset` use
 * `DEFAULT_RULESET`, exactly like `createMatch`'s own default.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { applyCommand, createMatch, legalCommands } from "../src/engine";
import type { CreateMatchInput } from "../src/engine";
import { createRng, type Rng } from "../src/rng";
import { replay } from "../src/sim/replay";
import { DEFAULT_RULESET } from "../src/constants";
import type { EngineContext } from "../src/types/cards";
import type { Command } from "../src/types/commands";
import type { MatchEvent } from "../src/types/events";
import type { Ruleset } from "../src/types/state";
import { createTestRegistry, cycledDeck } from "../__tests__/fixtures/content";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GOLDEN_DIR = join(__dirname, "..", "__tests__", "golden");

const P1 = "p1";
const P2 = "p2";

function makeCtx(): EngineContext {
  return { content: createTestRegistry() };
}

type Bias = "uniform" | "preferPlayThenAttack";

/** Picks one command from `pool` (always the real `legalCommands` output —
 * never fabricated) using `rng`. `excludeConcede` keeps a walk going
 * instead of ending the match the first time the RNG happens to land on
 * the always-present Concede option; `preferPlayThenAttack` biases toward
 * PlayCard, then Attack, then whatever's left (EndTurn/Concede), so a
 * fixture reliably exercises card/combat interactions instead of mostly
 * passing turns. */
function pickCommand(
  rng: Rng,
  pool: Command[],
  bias: Bias,
  excludeConcede: boolean,
): Command | undefined {
  const filtered = excludeConcede
    ? pool.filter((c) => c.type !== "Concede")
    : pool;
  const candidates = filtered.length > 0 ? filtered : pool;
  if (candidates.length === 0) return undefined;

  if (bias === "preferPlayThenAttack") {
    const playCards = candidates.filter((c) => c.type === "PlayCard");
    if (playCards.length > 0) return playCards[rng.nextInt(playCards.length)];
    const attacks = candidates.filter((c) => c.type === "Attack");
    if (attacks.length > 0) return attacks[rng.nextInt(attacks.length)];
  }
  return candidates[rng.nextInt(candidates.length)];
}

interface WalkStep {
  command: Command;
  events: MatchEvent[];
}

interface WalkResult {
  commands: Command[];
  steps: WalkStep[];
}

function runWalk(
  ctx: EngineContext,
  initialState: ReturnType<typeof createMatch>["state"],
  rng: Rng,
  opts: { maxSteps: number; bias: Bias; excludeConcede: boolean },
): WalkResult {
  let state = initialState;
  const commands: Command[] = [];
  const steps: WalkStep[] = [];

  for (let i = 0; i < opts.maxSteps; i++) {
    if (state.phase === "gameOver") break;
    const pool = [
      ...legalCommands(state, P1, ctx),
      ...legalCommands(state, P2, ctx),
    ];
    if (pool.length === 0) break;
    const command = pickCommand(rng, pool, opts.bias, opts.excludeConcede);
    if (!command) break;

    const result = applyCommand(state, command, ctx);
    if (!result.ok) {
      // legalCommands is the same authority applyCommand checks against —
      // this should be unreachable. Fail loudly if it ever isn't.
      throw new Error(
        `make-golden: sampled command was rejected: ${JSON.stringify(command)} -> ${result.error.code}: ${result.error.message}`,
      );
    }
    commands.push(command);
    steps.push({ command, events: result.events });
    state = result.state;
  }

  return { commands, steps };
}

interface GoldenFixture {
  name: string;
  matchId: string;
  seed: string;
  decks: { p1: string[]; p2: string[] };
  ruleset?: Ruleset;
  commands: Command[];
  expectedHash: string;
  expectedEventCount: number;
}

function buildFixture(
  name: string,
  seed: string,
  ruleset: Ruleset | undefined,
  deckP1: string[],
  deckP2: string[],
  commands: Command[],
): GoldenFixture {
  const ctx = makeCtx();
  const input: CreateMatchInput = {
    matchId: name,
    seed,
    ruleset,
    players: [
      { id: P1, deck: deckP1 },
      { id: P2, deck: deckP2 },
    ],
  };
  const replayed = replay(input, commands, ctx);
  if (!replayed.ok) {
    throw new Error(
      `make-golden(${name}): replay() rejected a command that was sampled as legal — ${replayed.error.code}: ${replayed.error.message} at index ${replayed.failedIndex}`,
    );
  }
  return {
    name,
    matchId: name,
    seed,
    decks: { p1: deckP1, p2: deckP2 },
    ruleset,
    commands,
    expectedHash: replayed.hash,
    expectedEventCount: replayed.events.length,
  };
}

// --- Fixture 1: plain combat down to a hero death ---------------------

function makeVanillaCombatFixture(): GoldenFixture {
  const name = "vanilla-combat-to-hero-death";
  const seed = "golden-vanilla-combat";
  const ruleset = DEFAULT_RULESET;
  const pool = [
    "vanilla-2-2",
    "m-a5-h3-charge",
    "m-a10-h5-charge",
    "vanilla-3-3",
  ];
  const deckP1 = cycledDeck(pool, ruleset.deckSize);
  const deckP2 = cycledDeck(pool, ruleset.deckSize);

  const ctx = makeCtx();
  const created = createMatch(
    {
      matchId: name,
      seed,
      ruleset,
      players: [
        { id: P1, deck: deckP1 },
        { id: P2, deck: deckP2 },
      ],
    },
    ctx,
  );
  const rng = createRng(`${seed}-walk`, 0);
  const { commands } = runWalk(ctx, created.state, rng, {
    maxSteps: 400,
    bias: "preferPlayThenAttack",
    excludeConcede: true,
  });
  return buildFixture(name, seed, undefined, deckP1, deckP2, commands);
}

// --- Fixture 2: mulligan phase into a few early turns -------------------

function makeMulliganEarlyGameFixture(): GoldenFixture {
  const name = "mulligan-and-early-game";
  const seed = "golden-mulligan-early";
  const ruleset = DEFAULT_RULESET;
  const pool = ["vanilla-1-1", "vanilla-2-2", "vanilla-3-3", "taunt-2-3"];
  const deckP1 = cycledDeck(pool, ruleset.deckSize);
  const deckP2 = cycledDeck(pool, ruleset.deckSize);

  const ctx = makeCtx();
  const created = createMatch(
    {
      matchId: name,
      seed,
      ruleset,
      players: [
        { id: P1, deck: deckP1 },
        { id: P2, deck: deckP2 },
      ],
    },
    ctx,
  );
  const rng = createRng(`${seed}-walk`, 0);
  const { commands } = runWalk(ctx, created.state, rng, {
    maxSteps: 16,
    bias: "uniform",
    excludeConcede: true,
  });
  return buildFixture(name, seed, undefined, deckP1, deckP2, commands);
}

// --- Fixture 3: a match settled by concede, not lethal -------------------

function makeConcedeFixture(): GoldenFixture {
  const name = "concede-mid-game";
  const seed = "golden-concede";
  const ruleset = DEFAULT_RULESET;
  const pool = ["vanilla-2-2", "vanilla-3-3", "spell-heal-4-chosen"];
  const deckP1 = cycledDeck(pool, ruleset.deckSize);
  const deckP2 = cycledDeck(pool, ruleset.deckSize);

  const ctx = makeCtx();
  const created = createMatch(
    {
      matchId: name,
      seed,
      ruleset,
      players: [
        { id: P1, deck: deckP1 },
        { id: P2, deck: deckP2 },
      ],
    },
    ctx,
  );
  const rng = createRng(`${seed}-walk`, 0);
  const { commands } = runWalk(ctx, created.state, rng, {
    maxSteps: 24,
    bias: "preferPlayThenAttack",
    excludeConcede: true,
  });

  // Finish with a deliberate Concede — still sourced from that state's own
  // legalCommands pool (Concede is always offered while the match is
  // live), just forced as the LAST pick instead of left to chance.
  let state = created.state;
  const ctx2 = makeCtx();
  for (const c of commands) {
    const r = applyCommand(state, c, ctx2);
    if (!r.ok)
      throw new Error(`make-golden(${name}): replay-to-finish-line failed`);
    state = r.state;
  }
  if (state.phase !== "gameOver") {
    const concedePool = legalCommands(state, state.activePlayerId, ctx2).filter(
      (c) => c.type === "Concede",
    );
    if (concedePool.length > 0) commands.push(concedePool[0]!);
  }

  return buildFixture(name, seed, undefined, deckP1, deckP2, commands);
}

// --- Fixture 4: board-cap pressure + artifact play/replace/destroy -------

function makeBoardFullArtifactsFixture(): GoldenFixture {
  const name = "board-full-and-artifacts";
  const seed = "golden-board-artifacts";
  const ruleset: Ruleset = {
    ...DEFAULT_RULESET,
    startingMana: 10,
    maxMana: 10,
  };
  const pool = [
    "vanilla-1-1",
    "zero-cost-1-1",
    "artifact-plain-2dur",
    "artifact-anthem-plus1-plus1",
  ];
  const deckP1 = cycledDeck(pool, ruleset.deckSize);
  const deckP2 = cycledDeck(pool, ruleset.deckSize);

  const ctx = makeCtx();
  const created = createMatch(
    {
      matchId: name,
      seed,
      ruleset,
      players: [
        { id: P1, deck: deckP1 },
        { id: P2, deck: deckP2 },
      ],
    },
    ctx,
  );
  const rng = createRng(`${seed}-walk`, 0);
  const { commands } = runWalk(ctx, created.state, rng, {
    maxSteps: 60,
    bias: "preferPlayThenAttack",
    excludeConcede: true,
  });
  return buildFixture(name, seed, ruleset, deckP1, deckP2, commands);
}

// --- Fixture 5: comprehensive — spells, artifacts, deathrattle chain, ----
// --- an aura-removal death, and fatigue, all in one fixture --------------

const COMPREHENSIVE_POOL = [
  "aura-plus0-plus2-self",
  "vanilla-1-1",
  "spell-draw-2-self",
  "artifact-plain-2dur",
  "deathrattle-3-random-enemy",
  "deathrattle-2-opponent-hero",
  "m-a5-h3-charge",
];

interface MechanicCheck {
  spells: boolean;
  artifacts: boolean;
  deathrattleChain: boolean;
  auraRemovalDeath: boolean;
  fatigue: boolean;
}

function checkMechanics(steps: WalkStep[]): MechanicCheck {
  const allEvents = steps.flatMap((s) => s.events);

  const spells = allEvents.some(
    (e) => e.type === "CardPlayed" && e.definitionId.startsWith("spell-"),
  );
  const artifacts = allEvents.some(
    (e) =>
      (e.type === "CardPlayed" && e.definitionId.startsWith("artifact-")) ||
      e.type === "ArtifactDestroyed",
  );
  const fatigue = allEvents.some((e) => e.type === "FatigueDamage");

  let deathrattleChain = false;
  let auraRemovalDeath = false;
  for (const step of steps) {
    const deathrattleTriggers = step.events.filter(
      (e) => e.type === "DeathrattleTriggered",
    );
    if (deathrattleTriggers.length >= 2) deathrattleChain = true;

    const died = step.events.filter((e) => e.type === "MinionDied");
    if (died.length >= 2) {
      const defIds = new Set(died.map((e) => e.definitionId));
      const auraSourceDied = died.some(
        (e) => e.definitionId === "aura-plus0-plus2-self",
      );
      if (auraSourceDied && defIds.size >= 2) auraRemovalDeath = true;
    }
  }

  return { spells, artifacts, deathrattleChain, auraRemovalDeath, fatigue };
}

function allMechanicsHit(check: MechanicCheck): boolean {
  return (
    check.spells &&
    check.artifacts &&
    check.deathrattleChain &&
    check.auraRemovalDeath &&
    check.fatigue
  );
}

function makeComprehensiveFixture(): GoldenFixture {
  const name = "comprehensive-mechanics";
  const ruleset: Ruleset = {
    ...DEFAULT_RULESET,
    deckSize: 10,
    startingMana: 10,
    maxMana: 10,
  };
  const deckP1 = cycledDeck(COMPREHENSIVE_POOL, ruleset.deckSize);
  const deckP2 = cycledDeck(COMPREHENSIVE_POOL, ruleset.deckSize);

  const MAX_SEED_ATTEMPTS = 60;
  const MAX_STEPS = 220;

  for (let attempt = 0; attempt < MAX_SEED_ATTEMPTS; attempt++) {
    const seed = `golden-comprehensive-${attempt}`;
    const ctx = makeCtx();
    const created = createMatch(
      {
        matchId: name,
        seed,
        ruleset,
        players: [
          { id: P1, deck: deckP1 },
          { id: P2, deck: deckP2 },
        ],
      },
      ctx,
    );
    const rng = createRng(`${seed}-walk`, 0);
    const { commands, steps } = runWalk(ctx, created.state, rng, {
      maxSteps: MAX_STEPS,
      bias: "preferPlayThenAttack",
      excludeConcede: true,
    });

    const check = checkMechanics(steps);
    if (allMechanicsHit(check)) {
      console.log(
        `  comprehensive fixture: seed "${seed}" hit all mechanics after ${attempt + 1} attempt(s):`,
        check,
      );
      return buildFixture(name, seed, ruleset, deckP1, deckP2, commands);
    }
  }

  throw new Error(
    `make-golden(${name}): no seed within ${MAX_SEED_ATTEMPTS} attempts (${MAX_STEPS} steps each) hit every required mechanic`,
  );
}

function main(): void {
  const fixtures = [
    makeVanillaCombatFixture(),
    makeMulliganEarlyGameFixture(),
    makeConcedeFixture(),
    makeBoardFullArtifactsFixture(),
    makeComprehensiveFixture(),
  ];

  for (const fixture of fixtures) {
    const filePath = join(GOLDEN_DIR, `${fixture.name}.json`);
    writeFileSync(filePath, `${JSON.stringify(fixture, null, 2)}\n`, "utf8");
    console.log(
      `wrote ${filePath} (${fixture.commands.length} commands, ${fixture.expectedEventCount} events, hash ${fixture.expectedHash})`,
    );
  }
}

main();
