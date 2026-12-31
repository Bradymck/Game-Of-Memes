import {
  DEFAULT_RULESET,
  applyCommand,
  createMatch,
  createRng,
  legalCommands,
  view,
} from "@gom/engine";
import type {
  CardDefinition,
  CardEffectBinding,
  CardInstanceView,
  Command,
  ContentRegistry,
  EngineContext,
  MatchState,
  MinionView,
  OpponentView,
  Phase,
  PlayerId,
  PlayerView,
  Rng,
  Ruleset,
  SelfView,
} from "@gom/engine";
import type { AIPolicy } from "../src/policy";

/**
 * A tiny in-memory content registry + match-setup harness for
 * `packages/ai`'s own test suite — deliberately NOT imported from
 * `packages/engine/__tests__/fixtures/*` (not part of `@gom/engine`'s
 * published "." export, and a foreign package reaching into another
 * package's `__tests__` directory would be its own kind of coupling bug).
 * Every scenario below is still reached by driving the REAL
 * `createMatch`/`applyCommand`/`view` — no hand-rolled rules logic, same
 * discipline `packages/engine`'s own tests follow.
 */

function creature(
  id: string,
  manaCost: number,
  attack: number,
  health: number,
  keywords: CardDefinition["keywords"] = [],
  effects: CardEffectBinding[] = [],
): CardDefinition {
  return {
    id,
    name: id,
    type: "Creature",
    manaCost,
    attack,
    health,
    keywords,
    effects,
    rarity: "Common",
    metadata: { image: "", ticker: "$TEST" },
  };
}

function spell(
  id: string,
  manaCost: number,
  effects: CardEffectBinding[] = [],
): CardDefinition {
  return {
    id,
    name: id,
    type: "Spell",
    manaCost,
    keywords: [],
    effects,
    rarity: "Common",
    metadata: { image: "", ticker: "$TEST" },
  };
}

function artifact(
  id: string,
  manaCost: number,
  durability: number,
  effects: CardEffectBinding[] = [],
): CardDefinition {
  return {
    id,
    name: id,
    type: "Artifact",
    manaCost,
    durability,
    keywords: [],
    effects,
    rarity: "Common",
    metadata: { image: "", ticker: "$TEST" },
  };
}

export const DEFS: CardDefinition[] = [
  creature("vanilla-1-1", 1, 1, 1),
  creature("vanilla-2-2", 2, 2, 2),
  creature("vanilla-3-3", 3, 3, 3),
  creature("vanilla-5-5", 5, 5, 5),
  creature("cheap-1", 1, 1, 1),
  creature("expensive-5", 5, 5, 5),
  creature("charge-3-3", 3, 3, 3, ["Charge"]),
  creature("taunt-2-3", 2, 2, 3, ["Taunt"]),
  spell("spell-damage-3-chosen", 2, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "dealDamage", selector: { kind: "chosen" }, amount: 3 },
    },
  ]),
  spell("spell-heal-4-chosen", 2, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "heal", selector: { kind: "chosen" }, amount: 4 },
    },
  ]),
  spell("spell-buff-chosen", 2, [
    {
      trigger: { kind: "battlecry" },
      effect: {
        kind: "buff",
        selector: { kind: "chosen" },
        attack: 2,
        health: 2,
      },
    },
  ]),
  spell("spell-freeze-chosen", 3, [
    {
      trigger: { kind: "battlecry" },
      effect: { kind: "freeze", selector: { kind: "chosen" } },
    },
  ]),
  artifact("artifact-plain-2dur", 2, 2),
];

export function createTestRegistry(): ContentRegistry {
  const byId = new Map(DEFS.map((d) => [d.id, d]));
  return { get: (id) => byId.get(id), has: (id) => byId.has(id) };
}

export function makeContext(): EngineContext {
  return { content: createTestRegistry() };
}

export const P1: PlayerId = "p1";
export const P2: PlayerId = "p2";

export const BIG_MANA_RULESET: Ruleset = {
  ...DEFAULT_RULESET,
  startingMana: 10,
  maxMana: 10,
};

export function repeatedDeck(definitionId: string, size = 30): string[] {
  return Array.from({ length: size }, () => definitionId);
}

export function cycledDeck(definitionIds: string[], size = 30): string[] {
  return Array.from(
    { length: size },
    (_, i) => definitionIds[i % definitionIds.length]!,
  );
}

const BASE_TEST_SEED = "ai-test-seed";
const MAX_SEED_SEARCH_ATTEMPTS = 200;

export interface FreshMatchOptions {
  seed?: string;
  deckP1?: string[];
  deckP2?: string[];
  ruleset?: Ruleset;
}

/** Builds a match, deterministically searching for a seed where P1 goes
 * first when `opts.seed` is omitted — mirrors
 * `packages/engine/__tests__/fixtures/harness.ts::freshMatch`. */
export function freshMatch(opts: FreshMatchOptions = {}): {
  ctx: EngineContext;
  state: MatchState;
} {
  const ctx = makeContext();
  const deckSize = opts.ruleset?.deckSize ?? DEFAULT_RULESET.deckSize;
  const build = (seed: string) =>
    createMatch(
      {
        matchId: "ai-test-match",
        seed,
        ruleset: opts.ruleset,
        players: [
          {
            id: P1,
            deck: opts.deckP1 ?? repeatedDeck("vanilla-2-2", deckSize),
          },
          {
            id: P2,
            deck: opts.deckP2 ?? repeatedDeck("vanilla-2-2", deckSize),
          },
        ],
      },
      ctx,
    );

  if (opts.seed !== undefined) {
    return { ctx, state: build(opts.seed).state };
  }
  for (let attempt = 0; attempt < MAX_SEED_SEARCH_ATTEMPTS; attempt++) {
    const { state } = build(`${BASE_TEST_SEED}-${attempt}`);
    if (state.activePlayerId === P1) return { ctx, state };
  }
  throw new Error(
    `ai test fixtures: could not find a seed making "${P1}" go first`,
  );
}

export function mulliganKeepAllBoth(
  state: MatchState,
  ctx: EngineContext,
): MatchState {
  let s = state;
  for (const playerId of Object.keys(s.players)) {
    const hand = s.players[playerId]!.zones.hand.map((c) => c.instanceId);
    const result = applyCommand(
      s,
      { type: "Mulligan", playerId, keepInstanceIds: hand },
      ctx,
    );
    if (!result.ok) {
      throw new Error(`fixture: mulligan failed: ${result.error.message}`);
    }
    s = result.state;
  }
  return s;
}

export function freshMainPhaseMatch(opts: FreshMatchOptions = {}): {
  ctx: EngineContext;
  state: MatchState;
} {
  const { ctx, state } = freshMatch(opts);
  return { ctx, state: mulliganKeepAllBoth(state, ctx) };
}

export function handInstanceIdFor(
  state: MatchState,
  playerId: PlayerId,
  definitionId: string,
): string {
  const card = state.players[playerId]!.zones.hand.find(
    (c) => c.definitionId === definitionId,
  );
  if (!card) {
    throw new Error(`fixture: no "${definitionId}" in "${playerId}"'s hand`);
  }
  return card.instanceId;
}

/** Runs an `applyCommand`, throwing (a test-setup bug, not a test case) on
 * rejection — every scenario builder below uses this so a broken setup
 * fails loudly at the point it went wrong. */
export function must(
  state: MatchState,
  ctx: EngineContext,
  command: Command,
): MatchState {
  const result = applyCommand(state, command, ctx);
  if (!result.ok) {
    throw new Error(`fixture: ${command.type} failed: ${result.error.message}`);
  }
  return result.state;
}

export function viewOf(
  state: MatchState,
  playerId: PlayerId,
  ctx: EngineContext,
): PlayerView {
  return view(state, playerId, ctx);
}

// --- Hand-built `PlayerView`/`CardInstanceView`/`MinionView` scenarios ----
//
// Deriving every scenario from a real, shuffled `MatchState` (as
// `freshMatch`/`freshMainPhaseMatch` above do) makes precise setups like
// "attacker with 4 attack, one killable and one unkillable enemy minion"
// awkward to hit deterministically without a seed-search per test. The
// builders below construct a `PlayerView` directly — the same pattern the
// PORTED reference suite (`apps/web/lib/__tests__/aiOpponent.test.ts`)
// used for its own `makeCard()` helper — and every scenario built this way
// is still run through the REAL `buildCandidates`/`isLegalFromView`/
// `createXPolicy` functions; only the input DATA is hand-built, never the
// rules logic that interprets it.

let handCardCounter = 0;
export function makeHandCard(
  overrides: Partial<CardInstanceView> = {},
): CardInstanceView {
  handCardCounter += 1;
  return {
    instanceId: `hand-${handCardCounter}`,
    definitionId: "vanilla-2-2",
    canPlay: true,
    requiresTarget: false,
    manaCost: 2,
    type: "Creature",
    ...overrides,
  };
}

let minionCounter = 0;
export function makeMinion(overrides: Partial<MinionView> = {}): MinionView {
  minionCounter += 1;
  return {
    instanceId: `minion-${minionCounter}`,
    definitionId: "vanilla-2-2",
    ownerId: P1,
    attack: 2,
    health: 2,
    maxHealth: 2,
    keywords: [],
    canAttack: true,
    attacksRemaining: 1,
    divineShieldActive: false,
    frozen: false,
    silenced: false,
    ...overrides,
  };
}

export function makeView(
  overrides: {
    phase?: Phase;
    turnNumber?: number;
    you?: PlayerId;
    activePlayerId?: PlayerId;
    self?: Partial<SelfView>;
    opponent?: Partial<OpponentView>;
  } = {},
): PlayerView {
  const you = overrides.you ?? P1;
  const opponentId = overrides.opponent?.id ?? P2;
  return {
    matchId: "hand-built-test-match",
    contentVersion: "0.0.0",
    phase: overrides.phase ?? "main",
    turnNumber: overrides.turnNumber ?? 1,
    activePlayerId: overrides.activePlayerId ?? you,
    you,
    winnerId: null,
    self: {
      heroHealth: 30,
      heroArmor: 0,
      mana: 10,
      maxMana: 10,
      hand: [],
      board: [],
      graveyard: [],
      artifact: null,
      deckCount: 20,
      fatigueCounter: 0,
      hasMulliganed: true,
      ...overrides.self,
    },
    opponent: {
      id: opponentId,
      heroHealth: 30,
      heroArmor: 0,
      mana: 10,
      maxMana: 10,
      handCount: 4,
      board: [],
      graveyard: [],
      artifact: null,
      deckCount: 20,
      fatigueCounter: 0,
      ...overrides.opponent,
    },
  };
}

// --- Real-match drivers, for the required legality/candidate-membership
// sweeps (`buildCandidates` never yields a command `isLegalFromView`
// rejects; a policy never returns a command outside its own candidate
// list) -------------------------------------------------------------------

/** Drives one match to completion (or the given command cap) using
 * `legalCommands`/`applyCommand` directly — the SERVER's own view of
 * legality, picked pseudo-randomly via a seeded `Rng` — purely to generate
 * a diverse spread of real `MatchState`s to build views from. Not an AI
 * policy: this never calls into `packages/ai` at all. */
export function driveRandomLegalStates(
  ctx: EngineContext,
  seed: string,
  maxCommands = 60,
): MatchState[] {
  const rng = createRng(seed, 0);
  const deckIds = [
    "vanilla-1-1",
    "vanilla-2-2",
    "vanilla-3-3",
    "expensive-5",
    "spell-damage-3-chosen",
    "spell-heal-4-chosen",
    "taunt-2-3",
    "charge-3-3",
  ];
  const { state: created } = createMatch(
    {
      matchId: "ai-sweep-match",
      seed,
      ruleset: BIG_MANA_RULESET,
      players: [
        { id: P1, deck: cycledDeck(deckIds, BIG_MANA_RULESET.deckSize) },
        { id: P2, deck: cycledDeck(deckIds, BIG_MANA_RULESET.deckSize) },
      ],
    },
    ctx,
  );

  let state = created;
  const states: MatchState[] = [state];
  for (let i = 0; i < maxCommands && state.phase !== "gameOver"; i++) {
    const pool = [
      ...legalCommands(state, P1, ctx),
      ...legalCommands(state, P2, ctx),
    ];
    if (pool.length === 0) break;
    const command = pool[rng.nextInt(pool.length)]!;
    const result = applyCommand(state, command, ctx);
    if (!result.ok) break;
    state = result.state;
    states.push(state);
  }
  return states;
}

export interface DrivenMatchResult {
  finalState: MatchState;
  commandCount: number;
  /** True for every command applied: it appeared (structurally) in the
   * candidate list the policy that returned it was actually offered. */
  everyCommandWasACandidate: boolean;
}

/** Drives one full match end-to-end with a real `AIPolicy` per seat —
 * the exact loop shape `packages/engine/sim/aiVsAi.ts` uses (ask the active
 * player's policy for a command from `buildCandidates(view(...))`, apply
 * it, repeat), reimplemented minimally here so `packages/ai`'s own test
 * suite can assert its required invariant without depending on
 * `packages/engine/sim` (a sibling package's dev-only harness, not part of
 * `@gom/engine`'s published surface). */
export function driveMatchWithPolicies(
  ctx: EngineContext,
  seed: string,
  policyA: AIPolicy,
  policyB: AIPolicy,
  aiRng: Rng,
  buildCandidatesFn: (view: PlayerView) => Command[],
  maxCommands = 300,
): DrivenMatchResult {
  const deckIds = [
    "vanilla-1-1",
    "vanilla-2-2",
    "vanilla-3-3",
    "expensive-5",
    "spell-damage-3-chosen",
    "spell-heal-4-chosen",
    "taunt-2-3",
    "charge-3-3",
  ];
  const { state: created } = createMatch(
    {
      matchId: "ai-policy-sweep-match",
      seed,
      ruleset: BIG_MANA_RULESET,
      players: [
        { id: P1, deck: cycledDeck(deckIds, BIG_MANA_RULESET.deckSize) },
        { id: P2, deck: cycledDeck(deckIds, BIG_MANA_RULESET.deckSize) },
      ],
    },
    ctx,
  );

  let state = created;
  let commandCount = 0;
  let everyCommandWasACandidate = true;
  const policies: Record<PlayerId, AIPolicy> = { [P1]: policyA, [P2]: policyB };

  const step = (playerId: PlayerId): boolean => {
    if (state.phase === "gameOver") return false;
    const v = view(state, playerId, ctx);
    const candidates = buildCandidatesFn(v);
    if (candidates.length === 0) return false;
    const command = policies[playerId]!(v, candidates, aiRng);
    const wasOffered = candidates.some(
      (c) => JSON.stringify(c) === JSON.stringify(command),
    );
    if (!wasOffered) everyCommandWasACandidate = false;
    const result = applyCommand(state, command, ctx);
    commandCount += 1;
    if (!result.ok) return false;
    state = result.state;
    return true;
  };

  while (state.phase !== "gameOver" && commandCount < maxCommands) {
    if (state.phase === "mulligan") {
      let progressed = false;
      for (const playerId of [P1, P2]) {
        if (state.players[playerId]?.hasMulliganed) continue;
        if (step(playerId)) progressed = true;
        if (state.phase !== "mulligan") break;
      }
      if (!progressed) break;
      continue;
    }
    if (!step(state.activePlayerId)) break;
  }

  return { finalState: state, commandCount, everyCommandWasACandidate };
}
