import { applyCommand, createMatch } from "../engine";
import type { CreateMatchInput, EngineError } from "../engine";
import { hashState } from "../serialize";
import type { EngineContext } from "../types/cards";
import type { Command } from "../types/commands";
import type { MatchEvent } from "../types/events";
import type { MatchState } from "../types/state";

/**
 * A pure fold over `commands`, starting from `createMatch(createMatchInput,
 * ctx)`: `commands.reduce(applyCommand, createMatch(...))`, exactly as the
 * design plan specifies. Since `createMatch` never touches wall-clock time
 * or unseeded RNG and `applyCommand` never mutates its input, calling this
 * twice with identical arguments always returns identical results —
 * that's the whole point (golden replays, `invariants.property.test.ts`'s
 * determinism check).
 *
 * Stops at the first `ok:false` `applyCommand` result rather than throwing
 * or silently skipping it — a rejected command partway through a stored
 * command log is itself useful information (a golden fixture drifting, or
 * a bad AI policy), so it's reported rather than swallowed. On success, the
 * returned `hash` is `hashState` of the final state (see `serialize.ts`).
 */
export type ReplayResult =
  | { ok: true; state: MatchState; events: MatchEvent[]; hash: string }
  | {
      ok: false;
      state: MatchState;
      events: MatchEvent[];
      error: EngineError;
      failedIndex: number;
      failedCommand: Command;
    };

export function replay(
  createMatchInput: CreateMatchInput,
  commands: Command[],
  ctx: EngineContext,
): ReplayResult {
  const created = createMatch(createMatchInput, ctx);
  let state = created.state;
  const events: MatchEvent[] = [...created.events];

  for (let i = 0; i < commands.length; i++) {
    const command = commands[i]!;
    const result = applyCommand(state, command, ctx);
    if (!result.ok) {
      return {
        ok: false,
        state,
        events,
        error: result.error,
        failedIndex: i,
        failedCommand: command,
      };
    }
    state = result.state;
    events.push(...result.events);
  }

  return { ok: true, state, events, hash: hashState(state) };
}
