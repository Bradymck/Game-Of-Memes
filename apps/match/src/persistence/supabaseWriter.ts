import type { PlayerId } from "@gom/engine";

/**
 * Phase 6 persistence: writes a completed match's result + event log +
 * command log to the dedicated Supabase project over PostgREST, using
 * `fetch` directly — no `@supabase/supabase-js` dependency in this Worker
 * (a service-role write is a handful of small HTTP calls; the SDK buys
 * nothing here and this package doesn't otherwise need it).
 *
 * IDEMPOTENCY: every insert uses `Prefer: resolution=ignore-duplicates`
 * (PostgREST's `INSERT ... ON CONFLICT DO NOTHING`), which only works
 * because every table's primary key is exactly the natural dedup key
 * (`gom_matches.match_id`; `gom_match_events`/`gom_match_commands`'s
 * composite `(match_id, seq)` — see the migration). A retried flush (the
 * whole point of `MatchRoom.attemptFlush`'s backoff loop) re-sends rows
 * that may already exist; the database silently drops the duplicates
 * instead of erroring or double-counting. `gom_player_stats` is NOT
 * written here at all — it's maintained by `gom_apply_match_result()`, a
 * trigger on `gom_matches` that fires only on the transition to
 * `complete = true` (see the migration's comment on why: this is what
 * makes an accidental double-flush, or a flush that partially failed
 * partway through, safe).
 *
 * FINDING 6 (partial-write correctness): `gom_matches` is inserted with
 * `complete: false` FIRST, then `gom_match_events`/`gom_match_commands`,
 * and only once every row has landed is `complete` flipped to `true` via
 * a final PATCH. If this writer crashes/fails partway through (e.g.
 * events insert succeeds but the commands insert 500s), the match row
 * exists but `complete` stays `false` forever until a retry finishes the
 * job — the stats trigger never fires on a false `complete` flag, and the
 * leaderboard view only counts `complete = true` matches, so a
 * half-written match can never be double-counted or counted before its
 * event/command rows actually landed.
 *
 * FINDING 9 (no fetch timeout): every request carries `AbortSignal.
 * timeout(cfg.timeoutMs)` (default 10s) — a hung PostgREST connection
 * used to be able to wedge a flush attempt (and therefore the DO's
 * `waitUntil`) indefinitely instead of failing fast into the existing
 * retry/backoff loop.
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
  /** Finding 9: per-request timeout, milliseconds. Defaults to 10s — a
   * PostgREST insert/patch of a few hundred rows at most has no business
   * taking longer, and a hung connection should fail fast into the
   * existing retry/backoff loop rather than block the DO's `waitUntil`
   * indefinitely. */
  timeoutMs?: number;
}

/** Sanitized failure detail — NEVER `details`/`hint`/the raw response
 * body (finding 2: a real PostgREST error body embeds the failing row,
 * which for these tables means player ids and full deck contents). Only
 * `code` (e.g. a Postgres error code like `"23514"`, or a synthetic one
 * for a non-JSON/network failure) and `message` survive, each truncated. */
export interface SanitizedError {
  code: string;
  message: string;
}

export type FlushResult =
  | { ok: true; skipped?: false }
  | { ok: true; skipped: true; reason: string }
  | {
      ok: false;
      /** "http" — the server responded, just not with 2xx (status is set).
       * "network" — the request never got a response at all (DNS, TCP
       * reset, timeout abort, ...). This is exactly the signal
       * `MatchRoom.attemptFlush` needs to classify a failure as terminal
       * (a real 4xx rejection of the data itself) vs transient (anything
       * that might succeed on retry) — see finding 1. */
      kind: "http" | "network";
      status?: number;
      table: string;
      error: SanitizedError;
    };

const DEFAULT_CHUNK_SIZE = 200;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_CODE_LEN = 64;
const MAX_MESSAGE_LEN = 300;

let loggedMissingConfigOnce = false;

export interface SupabaseWriter {
  flushMatch(
    record: MatchResultRecord,
    events: PersistedEventRow[],
    commands: PersistedCommandRow[],
  ): Promise<FlushResult>;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/**
 * Finding 2: parses a PostgREST error body and extracts ONLY `code` and
 * `message` — `details`/`hint` (which routinely embed the offending row,
 * e.g. `Key (match_id)=(...) already exists` is harmless, but a check
 * constraint violation's `details` can echo back full column values) are
 * never read, let alone returned or logged. A non-JSON or unexpectedly-
 * shaped body degrades to a generic sanitized error rather than ever
 * falling back to including the raw text.
 */
function sanitizePostgrestError(bodyText: string): SanitizedError {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const code = typeof parsed.code === "string" ? parsed.code : "UNKNOWN";
    const message =
      typeof parsed.message === "string" ? parsed.message : "no message";
    return {
      code: truncate(code, MAX_CODE_LEN),
      message: truncate(message, MAX_MESSAGE_LEN),
    };
  } catch {
    return {
      code: "UNPARSEABLE_ERROR_BODY",
      message: "response body was not valid JSON",
    };
  }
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
  const timeoutMs = cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const baseHeaders = {
    apikey: cfg.serviceRoleKey,
    Authorization: `Bearer ${cfg.serviceRoleKey}`,
    "Content-Type": "application/json",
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
          headers: {
            ...baseHeaders,
            // Insert-if-not-exists: PostgREST maps this to
            // `INSERT ... ON CONFLICT DO NOTHING` against the table's
            // primary key. `return=minimal` — the writer never needs the
            // row(s) back.
            Prefer: "resolution=ignore-duplicates,return=minimal",
          },
          body: JSON.stringify(chunk),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        return {
          ok: false,
          kind: "network",
          table,
          error: {
            code: "NETWORK_ERROR",
            message: truncate((err as Error).message, MAX_MESSAGE_LEN),
          },
        };
      }
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        return {
          ok: false,
          kind: "http",
          status: response.status,
          table,
          error: sanitizePostgrestError(body),
        };
      }
    }
    return { ok: true };
  }

  /** Finding 6: the final step of a flush — flips `complete` to `true`
   * for a match row that was inserted `complete: false` and now has every
   * event/command row landed alongside it. A plain `PATCH` (not an
   * upsert): idempotent on its own terms since setting the same value
   * twice has no side effect, and the migration's trigger additionally
   * guards `WHEN new.complete AND NOT old.complete` so even a genuinely
   * concurrent double-PATCH can't double-apply stats. */
  async function postgrestMarkComplete(matchId: string): Promise<FlushResult> {
    const table = "gom_matches";
    let response: Response;
    try {
      response = await fetchImpl(
        `${cfg.url}/rest/v1/${table}?match_id=eq.${encodeURIComponent(matchId)}`,
        {
          method: "PATCH",
          headers: { ...baseHeaders, Prefer: "return=minimal" },
          body: JSON.stringify({ complete: true }),
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
    } catch (err) {
      return {
        ok: false,
        kind: "network",
        table,
        error: {
          code: "NETWORK_ERROR",
          message: truncate((err as Error).message, MAX_MESSAGE_LEN),
        },
      };
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return {
        ok: false,
        kind: "http",
        status: response.status,
        table,
        error: sanitizePostgrestError(body),
      };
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
        // Finding 6: inserted false, flipped true only once events AND
        // commands have also landed — see this file's own doc comment.
        complete: false,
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

      const completeResult = await postgrestMarkComplete(record.matchId);
      if (!completeResult.ok) return completeResult;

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

/**
 * Finding 1: classifies an HTTP failure as terminal (retrying can never
 * help — the data itself was rejected) vs transient (worth another
 * attempt). 408 (Request Timeout) and 429 (Too Many Requests) are the
 * two 4xx codes that are NOT terminal despite being 4xx — both describe
 * the SERVER's momentary state, not a defect in the row being inserted.
 * Every other 4xx (400 malformed body, 404 unknown table/FK target, 409
 * conflict, 422 unprocessable, and critically a Postgres CHECK-constraint
 * violation like `23514` surfaced as HTTP 400) means retrying the exact
 * same bytes will fail forever. A network failure (no `status` at all)
 * is never terminal on its own — see `isTerminalFailure`.
 */
export function isTerminalHttpStatus(status: number): boolean {
  if (status === 408 || status === 429) return false;
  return status >= 400 && status < 500;
}

/** Finding 1: the one place that decides "stop retrying" vs "back off and
 * try again" from a `FlushResult` failure — a network error is always
 * transient (the request never even reached PostgREST), an HTTP failure
 * is terminal iff `isTerminalHttpStatus` says so. */
export function isTerminalFailure(
  result: Extract<FlushResult, { ok: false }>,
): boolean {
  if (result.kind === "network") return false;
  return result.status !== undefined && isTerminalHttpStatus(result.status);
}
