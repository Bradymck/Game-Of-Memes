import {
  applyCommand,
  createMatch,
  createRng,
  legalCommands,
  projectEvents,
  view,
  DEFAULT_RULESET,
} from "@gom/engine";
import type {
  Command,
  ContentRegistry,
  EngineContext,
  EngineError,
  MatchEvent,
  MatchState,
  PlayerId,
  PlayerView,
  Ruleset,
} from "@gom/engine";
import { buildCandidates, getPolicy } from "@gom/ai";
import type { Difficulty } from "@gom/ai";

/**
 * Single-player = the same engine running in the browser, per the plan's
 * client contract ("Single-player = same engine in the browser
 * (`createLocalMatch` + `packages/ai` policy through the same
 * `applyCommand`). Practice only: not ranked."). This file owns the whole
 * local match lifecycle: create the authoritative `MatchState`, accept the
 * human's commands, and drive the AI's turns through the exact same
 * `applyCommand` a real match server would use — no parallel rules
 * implementation, no shortcut for the AI seat.
 *
 * Fixed seat ids: stable so a replay (`{seed, playerDeck, aiDeck,
 * difficulty, replayLog()}`) can reconstruct an identical `createMatch`
 * call without this module needing to separately persist which id was
 * which.
 */
export const HUMAN_PLAYER_ID: PlayerId = "human";
export const AI_PLAYER_ID: PlayerId = "ai";

/** Safety valve mirroring `packages/ai/sim/aiVsAi.ts`'s `HARD_COMMAND_CAP`
 * — a well-behaved `AIPolicy` always eventually returns `EndTurn` (proven
 * by `packages/ai`'s own test suite), so this only guards against a
 * misbehaving policy spinning the browser tab forever. */
const AI_TURN_COMMAND_CAP = 200;

export interface CreateLocalMatchInput {
  /** Definition ids, pre-shuffle — same shape `createMatch` itself takes. */
  playerDeck: string[];
  aiDeck: string[];
  registry: ContentRegistry;
  difficulty: Difficulty;
  /** Omit to generate one from `crypto.getRandomValues` — the ONLY
   * non-deterministic input to a local match. Always stored on the
   * returned `LocalMatch` (`.seed`) so `{seed, playerDeck, aiDeck,
   * difficulty, replayLog()}` is enough to replay the match bit-for-bit
   * later, even when the caller didn't supply one. */
  seed?: string;
  /** NOT in the plan's abbreviated signature — added so tests (and any
   * future caller) can run on a smaller/faster ruleset without this
   * module inventing a second way to configure match rules. Same
   * "deviation, implementation requires it" pattern `packages/engine`'s
   * own `view()` doc comment documents for its own extra `ctx` param.
   * Defaults to `DEFAULT_RULESET`, exactly as `createMatch` itself does. */
  ruleset?: Ruleset;
  contentVersion?: string;
  /** Gates `LocalMatch.debugState()`. Off by default — the client contract
   * says the UI holds `PlayerView` only; this exists purely so a debug
   * tool/test can inspect the authoritative state without that becoming
   * the normal read path. */
  debug?: boolean;
}

export type SubmitResult = { ok: true } | { ok: false; error: EngineError };

export type MatchEventListener = (
  view: PlayerView,
  events: MatchEvent[],
) => void;

/** One step of the buffered event log: the human-projected events one
 * applied command (human or AI) produced, plus the human's view
 * immediately after. See `LocalMatch.subscribe`'s doc comment for why
 * this is buffered rather than fired live only. */
interface LogEntry {
  view: PlayerView;
  events: MatchEvent[];
}

export interface LocalMatch {
  /** Always freshly computed from the authoritative state (never cached),
   * for `HUMAN_PLAYER_ID` — mirrors `@gom/engine`'s own `view()`, which
   * makes the same guarantee for the same reason. */
  getView(): PlayerView;
  /** The human's currently-legal commands, from the engine's own
   * `legalCommands` run directly against the authoritative state — NOT
   * `@gom/ai`'s `buildCandidates(view(...))` path, which exists for a
   * client that only ever has a `PlayerView` (a real networked match). A
   * local match already holds the authoritative `MatchState`, so there is
   * a strictly more precise source of truth available and no reason to
   * route through the view-only reconstruction. */
  getLegalCommands(): Command[];
  /** Applies one command for `HUMAN_PLAYER_ID`. On success, notifies every
   * subscriber (see below) with the human's projected events for that
   * command, then — if it's now the AI's turn to act — drives the AI's
   * entire turn, one `applyCommand` at a time, notifying subscribers once
   * per AI command. On rejection, state is untouched and NO subscriber is
   * notified. */
  submit(command: Command): SubmitResult;
  /**
   * Registers `listener` for every event batch from this point in the
   * match onward — but first replays the FULL log of every batch already
   * produced since match creation (match start, an AI's own mulligan, an
   * AI going first, any commands already submitted), in order, so a late
   * subscriber (or a second one) never misses match-start events that
   * fired before it subscribed. Every subscriber sees the exact same
   * ordered sequence regardless of when it attaches. Returns an
   * unsubscribe function.
   */
  subscribe(listener: MatchEventListener): () => void;
  /** Every command actually applied since creation, human's and AI's,
   * in the exact order `applyCommand` ran them. Does NOT include the
   * implicit match-creation step itself (that's `{seed, playerDeck,
   * aiDeck, ruleset}`, not a `Command`). `commands.reduce(applyCommand,
   * createMatch({..., seed}, ctx).state)` reproduces the identical final
   * state — the match's own RNG is seeded purely from `seed`, and the
   * AI's separate decision-only `Rng` stream (see `@gom/ai/src/policy.ts`)
   * only ever influenced WHICH commands got submitted, already baked into
   * this list. */
  replayLog(): Command[];
  /** The seed this match was created with (generated via
   * `crypto.getRandomValues` when the caller didn't supply one) — store
   * this alongside `replayLog()` to reproduce the match later. */
  readonly seed: string;
  /** `undefined` unless `debug: true` was passed to `createLocalMatch` —
   * see that option's doc comment. */
  debugState(): MatchState | undefined;
}

function randomSeed(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function createLocalMatch(input: CreateLocalMatchInput): LocalMatch {
  const seed = input.seed ?? randomSeed();
  const ruleset = input.ruleset ?? DEFAULT_RULESET;
  const ctx: EngineContext = { content: input.registry };
  const policy = getPolicy(input.difficulty);
  const aiRng = createRng(`${seed}-ai`, 0);

  const created = createMatch(
    {
      matchId: `local-${seed}`,
      seed,
      ruleset,
      contentVersion: input.contentVersion,
      players: [
        { id: HUMAN_PLAYER_ID, deck: input.playerDeck },
        { id: AI_PLAYER_ID, deck: input.aiDeck },
      ],
    },
    ctx,
  );

  let state: MatchState = created.state;
  const replay: Command[] = [];
  const log: LogEntry[] = [];
  const listeners = new Set<MatchEventListener>();

  const currentHumanView = (): PlayerView => view(state, HUMAN_PLAYER_ID, ctx);

  /** Appends one entry to the buffered log and fans it out to every
   * listener already attached — called exactly once per applied command
   * (human or AI), plus once for match creation itself, regardless of
   * whether that step produced any events (an AI's keep-everything
   * mulligan that isn't the second one yet produces zero `CardDrawn`
   * events but still flips `hasMulliganed`, which subscribers may care
   * about). */
  function record(events: MatchEvent[]): void {
    const entry: LogEntry = { view: currentHumanView(), events };
    log.push(entry);
    for (const listener of listeners) listener(entry.view, entry.events);
  }

  /** Runs one AI decision (from `view`/`buildCandidates`/`policy`/
   * `aiRng`) through the SAME `applyCommand` the human's own commands go
   * through, records the result, and reports whether it applied cleanly. */
  function stepAi(): boolean {
    const aiView = view(state, AI_PLAYER_ID, ctx);
    const candidates = buildCandidates(aiView);
    if (candidates.length === 0) return false;
    const command = policy(aiView, candidates, aiRng);
    const result = applyCommand(state, command, ctx);
    if (!result.ok) {
      // A well-behaved AIPolicy never returns a command outside its own
      // candidate list (asserted by packages/ai's own tests) — if it ever
      // does, stop driving rather than loop or crash the tab.
      return false;
    }
    state = result.state;
    replay.push(command);
    record(projectEvents(result.events, HUMAN_PLAYER_ID));
    return command.type !== "EndTurn" && state.phase !== "gameOver";
  }

  /** Drives the AI's entire turn (or its mulligan, or both in sequence —
   * `stepAi` above handles either phase via the same `buildCandidates`),
   * one `applyCommand` per iteration, stopping at `EndTurn`, match end, a
   * rejected command, or the safety cap. */
  function driveAiWhileActive(): void {
    let steps = 0;
    while (steps < AI_TURN_COMMAND_CAP) {
      if (state.phase === "gameOver") return;
      const aiTurnToAct =
        state.phase === "mulligan"
          ? state.players[AI_PLAYER_ID]?.hasMulliganed === false
          : state.phase === "main" && state.activePlayerId === AI_PLAYER_ID;
      if (!aiTurnToAct) return;
      steps += 1;
      if (!stepAi()) return;
    }
  }

  // Match-creation events (MatchStarted, and TurnStarted if the ruleset
  // has mulligan disabled) are logged as step zero, then the AI's own
  // mulligan and/or its first turn (if it goes first) run immediately —
  // per this file's contract: "after the human's EndTurn (and at match
  // start if the AI goes first, and during mulligan for the AI seat)".
  record(projectEvents(created.events, HUMAN_PLAYER_ID));
  driveAiWhileActive();

  return {
    getView: currentHumanView,

    getLegalCommands(): Command[] {
      return legalCommands(state, HUMAN_PLAYER_ID, ctx);
    },

    submit(command: Command): SubmitResult {
      const result = applyCommand(state, command, ctx);
      if (!result.ok) return { ok: false, error: result.error };
      state = result.state;
      replay.push(command);
      record(projectEvents(result.events, HUMAN_PLAYER_ID));
      driveAiWhileActive();
      return { ok: true };
    },

    subscribe(listener: MatchEventListener): () => void {
      for (const entry of log) listener(entry.view, entry.events);
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    replayLog(): Command[] {
      return [...replay];
    },

    seed,

    debugState(): MatchState | undefined {
      return input.debug ? state : undefined;
    },
  };
}
