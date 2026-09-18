import type { PlayerId } from "@gom/engine";

/**
 * Phase 6 persistence: writes a completed match's result + event log +
 * command log to the dedicated Supabase project over PostgREST, using
 * `fetch` directly — no `@supabase/supabase-js` dependency in this Worker
 * (a service-role write is three small HTTP calls; the SDK buys nothing
 * here and this package doesn't otherwise need it).
 *
 * IDEMPOTENCY: every insert uses `Prefer: resolution=ignore-duplicates`
 * (PostgREST's `INSERT ... ON CONFLICT DO NOTHING`), which only works
 * because every table's primary key is exactly the natural dedup key
 * (`gom_matches.match_id`; `gom_match_events`/`gom_match_commands`'s
 * composite `(match_id, seq)` — see the migration). A retried flush (the
 * whole point of `MatchRoom.attemptFlush`'s backoff loop) re-sends rows
 * that may already exist; the database silently drops the duplicates
 * instead of erroring or double-counting. `gom_player_stats` is NOT
 * written here at all — it's maintained by `gom_apply_match_result()`, an
 * `AFTER INSERT` trigger on `gom_matches` (see the migration's comment on
 * why: the trigger only ever fires on a row that was ACTUALLY inserted,
 * which is a strictly stronger idempotency guarantee than anything an
 * app-level retry could implement against a plain counter increment — an
 * `UPDATE ... SET wins = wins + 1` sent twice has no way to tell "this is
 * a retry" from "this player really won twice").
 *
 * No `@supabase/supabase-js`, no ORM: this is intentionally the simplest
 * thing that can be idempotent and testable with an injected `fetch`.
 */

export interface MatchResultRecord {
  matchId: string;
  contentVersion: string;
  seed: string;
  playerIds: [PlayerId, PlayerId];
  deckSnapshot: Record<PlayerId, string[]>;
  winnerId: PlayerId | null;
  endReason: "hero_death" | "concede" | "timeout" | "aborted";
  turnCount: number;
  commandCount: number;
  /** `@gom/engine`'s `hashState(finalState)`. */
  finalStateHash: string;
  /** Epoch milliseconds (`MatchMeta.createdAt` / `Date.now()` at
   * MatchEnded) — converted to ISO 8601 at the PostgREST boundary. */
  startedAt: number;
  endedAt: number;
}

export interface PersistedEventRow {
  serverSeq: number;
  playerVisibility: string;
  /** The raw `MatchEvent`, exactly as stored in the DO's local `events`
   * SQLite table — `unknown` here since this module has no reason to
   * depend on `@gom/protocol`'s event union beyond "it's JSON". */
  event: unknown;
}

export interface PersistedCommandRow {
  cmdSeq: number;
  playerId: PlayerId | null;
  /** The raw `Command` that was applied at this step — see
   * `MatchRoom`'s `atomicWrite` doc comment for exactly which call sites
   * populate this table. */
  command: unknown;
}

export interface SupabaseWriterConfig {
  url: string;
  serviceRoleKey: string;
  /** Injectable for tests (`@cloudflare/vitest-pool-workers`); defaults
   * to the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Rows per PostgREST bulk-insert request. Small on purpose (a match's
   * event/command log is at most a few hundred rows) — chunking exists so
   * an unusually long match never risks one oversized request body. */
  chunkSize?: number;
}

export type FlushResult =
  | { ok: true; skipped?: false }
  | { ok: true; skipped: true; reason: string }
  | { ok: false; reason: string };

const DEFAULT_CHUNK_SIZE = 200;

let loggedMissingConfigOnce = false;

export interface SupabaseWriter {
  flushMatch(
    record: MatchResultRecord,
    events: PersistedEventRow[],
    commands: PersistedCommandRow[],
  ): Promise<FlushResult>;
}

/**
 * Builds a writer bound to `config`. `config === null` means
 * `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` aren't set (e.g. local
 * `wrangler dev` / the e2e suite with no Supabase project available) —
 * `flushMatch` then no-ops gracefully: logs exactly once per Worker
 * isolate (never per match, which could spam thousands of times against
 * a live traffic Worker with persistence simply not configured yet) and
 * returns `{ ok: true, skipped: true }` so `MatchRoom` marks the match
 * flushed and never retries. Persistence is additive — a missing
 * Supabase config must never block or degrade the actual game.
 */
export function createSupabaseWriter(
  config: SupabaseWriterConfig | null,
): SupabaseWriter {
  if (!config) {
    return {
      async flushMatch() {
        if (!loggedMissingConfigOnce) {
          loggedMissingConfigOnce = true;
          console.warn(
            "[gom-match] SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY not set; " +
              "match persistence is disabled for this Worker isolate. " +
              "Matches still complete normally for players; only the " +
              "leaderboard/replay record is skipped. (logged once)",
          );
        }
        return { ok: true, skipped: true, reason: "supabase not configured" };
      },
    };
  }

  // Captured into a local `const` so TypeScript's control-flow narrowing
  // (config is `SupabaseWriterConfig`, not `| null`, past the guard
  // above) survives inside the nested closures below — narrowing a
  // function PARAMETER does not reliably persist into a nested function
  // expression the way narrowing a local `const` does.
  const cfg = config;
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const chunkSize = cfg.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const baseHeaders = {
    apikey: cfg.serviceRoleKey,
    Authorization: `Bearer ${cfg.serviceRoleKey}`,
    "Content-Type": "application/json",
    // Insert-if-not-exists: PostgREST maps this to
    // `INSERT ... ON CONFLICT DO NOTHING` against the table's primary
    // key. `return=minimal` — the writer never needs the row(s) back.
    Prefer: "resolution=ignore-duplicates,return=minimal",
  };

  async function postgrestInsert(
    table: string,
    rows: Record<string, unknown>[],
  ): Promise<FlushResult> {
    if (rows.length === 0) return { ok: true };

    for (let i = 0; i < rows.length; i += chunkSize) {
      const chunk = rows.slice(i, i + chunkSize);
      let response: Response;
      try {
        response = await fetchImpl(`${cfg.url}/rest/v1/${table}`, {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify(chunk),
        });
      } catch (err) {
        return {
          ok: false,
          reason: `${table}: network error (${(err as Error).message})`,
        };
      }
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        return {
          ok: false,
          reason: `${table}: HTTP ${response.status} ${body.slice(0, 500)}`,
        };
      }
    }
    return { ok: true };
  }

  return {
    async flushMatch(record, events, commands) {
      const matchRow = {
        match_id: record.matchId,
        content_version: record.contentVersion,
        seed: record.seed,
        player_ids: record.playerIds,
        deck_snapshot: record.deckSnapshot,
        winner_id: record.winnerId,
        end_reason: record.endReason,
        turn_count: record.turnCount,
        command_count: record.commandCount,
        final_state_hash: record.finalStateHash,
        started_at: new Date(record.startedAt).toISOString(),
        ended_at: new Date(record.endedAt).toISOString(),
      };

      // Match row FIRST: `gom_match_events`/`gom_match_commands` both
      // have a foreign key to `gom_matches.match_id`, so inserting either
      // before the match row exists would fail outright rather than just
      // being redundant-but-harmless.
      const matchResult = await postgrestInsert("gom_matches", [matchRow]);
      if (!matchResult.ok) return matchResult;

      const eventsResult = await postgrestInsert(
        "gom_match_events",
        events.map((e) => ({
          match_id: record.matchId,
          server_seq: e.serverSeq,
          player_visibility: e.playerVisibility,
          event: e.event,
        })),
      );
      if (!eventsResult.ok) return eventsResult;

      const commandsResult = await postgrestInsert(
        "gom_match_commands",
        commands.map((c) => ({
          match_id: record.matchId,
          cmd_seq: c.cmdSeq,
          player_id: c.playerId,
          command: c.command,
        })),
      );
      if (!commandsResult.ok) return commandsResult;

      return { ok: true };
    },
  };
}

/** Reads `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` off `env` (both
 * optional — see this module's doc comment on the `config === null`
 * path) into a `SupabaseWriterConfig`, or `null` if either is unset. */
export function supabaseWriterConfigFromEnv(env: {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}): SupabaseWriterConfig | null {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return {
    url: env.SUPABASE_URL,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
  };
}
