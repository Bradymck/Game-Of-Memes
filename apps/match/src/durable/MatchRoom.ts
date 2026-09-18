import { DurableObject } from "cloudflare:workers";
import {
  applyCommand,
  createMatch,
  hashState,
  projectEvents,
  view as buildView,
  type CardDefinition,
  type Command,
  type EngineContext,
  type MatchEvent,
  type MatchState,
  type PlayerId,
} from "@gom/engine";
import {
  ClientMessageSchema,
  ClientMessageVersionOnlySchema,
  PROTOCOL_VERSION,
  ResyncRequestSchema,
  SinceRequestSchema,
  type ClientMessage,
  type RejectedCode,
  type ServerMessage,
} from "@gom/protocol";
import { buildContentRegistry, getContentSource } from "../content/registry";
import type { Env } from "../env";
import {
  createSupabaseWriter,
  isTerminalFailure,
  supabaseWriterConfigFromEnv,
  type FlushResult,
  type MatchResultRecord,
  type PersistedCommandRow,
  type PersistedEventRow,
  type SanitizedError,
} from "../persistence/supabaseWriter";
import { TokenBucketLimiter } from "../rateLimit";
import {
  DISCONNECT_GRACE_MS,
  FLUSH_BASE_BACKOFF_MS,
  FLUSH_MAX_BACKOFF_MS,
  MAX_CONSECUTIVE_TIMEOUTS,
  MULLIGAN_TIMEOUT_MS,
  ROOM_EXPIRY_MS,
  TURN_TIMEOUT_MS,
  currentPhaseDeadline,
  earliestTimer,
  emptyTimers,
  nextDeadline,
  type MatchTimers,
} from "./timers";

/** One row of the local `commands` SQLite table — see `atomicWrite`'s doc
 * comment for why this exists alongside `events` (the engine's `replay()`
 * folds Commands, not Events; this table is Phase 6's replay input). */
interface AppliedCommand {
  playerId: PlayerId | null;
  command: Command;
}

/**
 * Phase 6: this match's Supabase flush status. Stored under KV key
 * `flushStatus` — the actual idempotency guard for `attemptFlush`
 * (independent of, and stronger than, the PostgREST-level `ON CONFLICT DO
 * NOTHING` in `supabaseWriter.ts`: this stops the DO from even attempting
 * a redundant flush after the first success).
 *
 * FINDING 3 (durability across a DO eviction): a `pending` marker is
 * written in the SAME `atomicWrite` as the gameOver state transition
 * itself (see `atomicWrite`'s own logic below) — so even if the DO is
 * evicted between that transition and the `waitUntil`-scheduled
 * `attemptFlush` ever actually running, the marker (and an immediate
 * `timers.flushRetryAt`) are already durable, and the alarm this file
 * already schedules from that same synchronous write survives
 * independently of whether the `waitUntil` task ever completes.
 *
 * FINDING 1 (no infinite retry of a permanently-rejected row): `failed`
 * is terminal — set once a flush attempt gets a non-retryable 4xx (e.g. a
 * Postgres CHECK-constraint violation surfaced as HTTP 400) or once
 * `MAX_FLUSH_ATTEMPTS` transient failures have accumulated. `attemptFlush`
 * never schedules another retry once `state` is `"failed"`.
 *
 * ROUND-3 FINDING N5 (`inflight` — a claimed-but-not-yet-resolved
 * attempt): a `waitUntil`-scheduled `attemptFlush()` (fired right after
 * `MatchEnded` broadcasts) can race a `flushRetry` alarm firing for the
 * SAME match — both could previously read `flushStatus.state ===
 * "pending"` before either had written anything back, both would then
 * make their own concurrent PostgREST calls, and whichever call's result
 * landed LAST won the final write — including a stale, now-irrelevant
 * failure overwriting an already-`succeeded` flush. `inflight` closes
 * this: `claimFlushAttempt()` atomically (inside one synchronous
 * `transactionSync`, so no other call can observe the state in between)
 * transitions `pending -> inflight` with a fresh `attemptId` before any
 * `await` happens, so a second, later call sees `inflight` (not
 * `pending`) and bails immediately without ever starting its own network
 * call. The eventual completion write (`tryCompleteFlush`) only applies
 * if the CURRENT stored status is still `inflight` with that SAME
 * `attemptId` — a stale attempt's result (one that lost the claim race,
 * or whose claim was later superseded) is silently ignored rather than
 * clobbering whatever the winning attempt already wrote.
 */
type FlushStatus =
  | { state: "pending"; attempts: number }
  | { state: "inflight"; attempts: number; attemptId: string }
  | { state: "succeeded"; flushedAt: number; attempts: number }
  | {
      state: "failed";
      code: string;
      attempts: number;
      /** ROUND-3 FINDING N3: `code` only, plus an ALLOWLISTED short
       * `reason` category (see `classifyFlushErrorCode`) — never the raw
       * PostgREST `message`. `supabaseWriter.ts`'s own sanitization
       * already strips `details`/`hint` from the response body, but the
       * `message` field it keeps can still embed row values (e.g. a
       * foreign-key violation's default Postgres message routinely
       * echoes the offending key) — so `message` never reaches
       * `flushStatus` or a log line here, only in `supabaseWriter.ts`'s
       * own return value, which nothing else persists or logs. */
      lastError: FlushErrorSummary;
    };

/** ROUND-3 FINDING N3: a fixed, allowlisted set of short reason
 * categories — never free text, never anything derived from the raw
 * Postgres `message`. Codes not on this list collapse to `"other"`
 * rather than ever falling back to including the original message. */
const FLUSH_ERROR_REASONS: Record<string, string> = {
  "23505": "duplicate_key",
  "23503": "foreign_key_violation",
  "23514": "check_constraint_violation",
  "23502": "not_null_violation",
  "22001": "value_too_long",
  "42501": "insufficient_privilege",
  "42P01": "undefined_table",
  NETWORK_ERROR: "network_error",
  UNPARSEABLE_ERROR_BODY: "unparseable_response",
  UNKNOWN: "unknown",
};

interface FlushErrorSummary {
  code: string;
  reason: string;
}

/** Maps a `SanitizedError.code` to an allowlisted `reason` category —
 * the ONLY thing derived from a PostgREST error that this file ever
 * stores or logs (see `FlushStatus`'s `lastError` doc comment). */
function classifyFlushErrorCode(code: string): string {
  return FLUSH_ERROR_REASONS[code] ?? "other";
}

/** ROUND-3 FINDING N3: builds the sanitized-further `FlushErrorSummary`
 * this file persists/logs from a `supabaseWriter.ts` `SanitizedError` —
 * the one and only place `.message` is read and then discarded. */
function summarizeFlushError(error: SanitizedError): FlushErrorSummary {
  return { code: error.code, reason: classifyFlushErrorCode(error.code) };
}

/** Finding 1: a permanently-rejected row (or a persistently-unreachable
 * Supabase project) stops retrying after this many attempts rather than
 * backing off forever at the 5-minute cap. */
const MAX_FLUSH_ATTEMPTS = 8;

export interface MatchMeta {
  matchId: string;
  playerIds: [PlayerId, PlayerId];
  seed: string;
  contentVersion: string;
  deckSnapshot: Record<PlayerId, string[]>;
  createdAt: number;
  /**
   * Phase 2c: server-DERIVED `CardDefinition`s for every pending card
   * either seat's deck referenced, keyed by id — `Lobby.ts`'s
   * `resolvePendingCards` verification result, forwarded here via
   * `SeedRequestBody.derivedDefinitions` at seed time. `{}` for the
   * common case (no pending cards in this match). Needed for the WHOLE
   * lifetime of the match (not just at seed): `getEngineContext()` merges
   * these into the `ContentRegistry` every `applyCommand`/`buildView`
   * call uses, and `welcome`/`resync` ship them to both clients so a
   * pending card's real name/art/stats render correctly on either side.
   */
  derivedDefinitions: Record<string, CardDefinition>;
}

export interface SeatRecord {
  playerId: PlayerId;
  /** Every ticket `jti` this seat has ever redeemed (finding 3: also
   * doubles as "has this seat ever connected" — `usedJtis.length === 0`
   * means a reconnect attempt has nothing to reconnect TO, since there is
   * no longer a separate reconnect token to check instead). */
  usedJtis: string[];
  lastAppliedClientSeq: number;
  connected: boolean;
  consecutiveTimeouts: number;
}

export type Seats = Record<PlayerId, SeatRecord>;

export interface SeedRequestBody {
  matchId: string;
  seed: string;
  players: [{ id: PlayerId; deck: string[] }, { id: PlayerId; deck: string[] }];
  /** Phase 2c: `Lobby.ts`'s merged `resolvePendingCards` result across
   * both seats — see `MatchMeta.derivedDefinitions`'s own doc comment.
   * Optional so an older/test caller that never sets it still seeds a
   * match with no pending cards, unchanged from before this stage. */
  derivedDefinitions?: Record<string, CardDefinition>;
}

const SEAT_TAG_PREFIX = "seat:";

/** Finding 6: frames larger than this are refused before they're even
 * JSON-parsed. */
const MAX_FRAME_BYTES = 16 * 1024;
/** Finding 6: an oversized frame or a rate-limit violation counts as one
 * "abuse strike"; a seat's socket is closed (4008) once it accumulates
 * this many. */
const MAX_ABUSE_STRIKES = 5;
/** Finding 6: per-seat message budget — 20 messages / 10s, burst 10. */
const MESSAGE_RATE_LIMIT = { capacity: 10, refillPerSecond: 2 };

/**
 * The authoritative match server. One `MatchRoom` instance per match
 * (`idFromName(matchId)`, minted by `Lobby` on both-ready — see `Lobby.
 * ts`/`index.ts`). SQLite-backed (`wrangler.toml`'s `new_sqlite_classes`
 * migration). All storage access goes through the synchronous
 * `ctx.storage.kv`/`ctx.storage.sql` APIs (finding 13) rather than the
 * async KV-shaped `ctx.storage.get/put` — a SQLite-backed Durable Object
 * exposes both; the synchronous forms are what `ctx.storage.transactionSync`
 * (also finding 13) can wrap into one atomic write, and using them
 * everywhere (not just inside transactions) keeps one storage style
 * instead of two drifting ones.
 *
 * The `events` SQL table is created lazily, inside `handleSeed` (finding
 * 5) — NOT in the constructor — so merely constructing a `MatchRoom`
 * instance for an unseeded/bogus matchId (reachable by an authenticated
 * client hitting `GET /match/<anything>/ws`) creates no storage at all;
 * `handleWebSocketUpgrade` returns 404 for that case before ever touching
 * `this.sql`.
 *
 * HARD RULE this file follows throughout: every game-rule decision comes
 * from `@gom/engine`'s `applyCommand`/`createMatch`/`view`/`projectEvents`
 * — this class never re-derives mana costs, legality, damage, or hidden-
 * info redaction. `Timeout`/`Abort` (finding 4) replaced the one narrow
 * exception that used to exist here (`relabelMatchEndedReason`, which
 * hand-edited a real `Concede` event's `reason` field after the fact) —
 * a 3-strike timeout now applies a real `Timeout` command and a room
 * expiry now applies a real `Abort` command, so every `MatchEnded` event
 * this class ever broadcasts is first-class engine output.
 */
export class MatchRoom extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private engineContextCache: EngineContext | null = null;
  private readonly messageLimiter = new TokenBucketLimiter(MESSAGE_RATE_LIMIT);
  private readonly abuseStrikes = new Map<PlayerId, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
  }

  // --- Storage helpers (synchronous — see class doc comment) -----------

  private ensureSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS events (
        serverSeq INTEGER PRIMARY KEY,
        playerVisibility TEXT NOT NULL,
        json TEXT NOT NULL
      )
    `);
    // Phase 6: the actual replay() input (see `AppliedCommand`'s doc
    // comment above) — every `applyCommand` call site in this file logs
    // its command here, in application order, in the SAME
    // `atomicWrite`/`transactionSync` as the events/state it produced.
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS commands (
        cmdSeq INTEGER PRIMARY KEY,
        playerId TEXT,
        json TEXT NOT NULL
      )
    `);
  }

  private tryGetMeta(): MatchMeta | null {
    return this.ctx.storage.kv.get<MatchMeta>("meta") ?? null;
  }

  private getMeta(): MatchMeta {
    const meta = this.tryGetMeta();
    if (!meta) throw new Error("MatchRoom: not seeded yet");
    return meta;
  }

  private getSeats(): Seats {
    const seats = this.ctx.storage.kv.get<Seats>("seats");
    if (!seats) throw new Error("MatchRoom: not seeded yet");
    return seats;
  }

  private getMatchState(): MatchState {
    const state = this.ctx.storage.kv.get<MatchState>("matchState");
    if (!state) throw new Error("MatchRoom: not seeded yet");
    return state;
  }

  private getTimers(): MatchTimers {
    return this.ctx.storage.kv.get<MatchTimers>("timers") ?? emptyTimers();
  }

  /** `-1` means "no events yet" (finding 13's exact `since` semantics —
   * never clamped to 0, which used to make "no events" and "one event at
   * serverSeq 0" indistinguishable). Never actually `-1` once seeded,
   * since `createMatch` always emits at least `MatchStarted` — kept exact
   * rather than clamped anyway, since clamping is exactly the bug. */
  private highWaterMark(): number {
    return (this.ctx.storage.kv.get<number>("nextServerSeq") ?? 0) - 1;
  }

  private getEngineContext(): EngineContext {
    if (!this.engineContextCache) {
      // Finding 6: cache the `ContentRegistry` on the DO instance instead
      // of rebuilding it from `STARTER_SET` on every single message —
      // `getContentSource(this.env)` is pure and `this.env` never changes
      // for the lifetime of this instance, so this is safe for as long as
      // the instance lives (a fresh instance after eviction rebuilds it
      // once, which is correct and cheap).
      //
      // Phase 2c: merges in this match's own `derivedDefinitions` (a
      // pending card verified server-side by `Lobby.ts` at ready time,
      // stored in `MatchMeta` at seed) — without this, playing a
      // verified pending card would fail `applyCommand`'s own
      // `UNKNOWN_CARD_DEFINITION` check the moment it's cast, since the
      // published snapshot alone never contains it. `tryGetMeta()` is
      // always populated by the time this is called for real (seeding
      // happens synchronously before any WS connect ever reaches this
      // method) — `?? {}` only matters for an unseeded/bogus instance,
      // which every real call site already guards against separately.
      const source = getContentSource(this.env);
      const derivedDefinitions = this.tryGetMeta()?.derivedDefinitions ?? {};
      this.engineContextCache = {
        content: buildContentRegistry(
          source,
          Object.values(derivedDefinitions),
        ),
      };
    }
    return this.engineContextCache;
  }

  /**
   * Groups a set of related writes (KV-shaped state plus an `events` SQL
   * insert batch) into one `ctx.storage.transactionSync` (finding 13):
   * previously `meta`/`seats`/`matchState`/`timers`/the events table were
   * written via separate `await`ed calls, so a crash mid-sequence (DO
   * eviction, uncaught exception) could persist a partial, inconsistent
   * write (e.g. a new `matchState` with no matching event log entry, or
   * vice versa). Everything passed here commits together or not at all.
   */
  private atomicWrite(input: {
    meta?: MatchMeta;
    seats?: Seats;
    timers?: MatchTimers;
    matchState?: MatchState;
    events?: MatchEvent[];
    /** Phase 6: the command(s) that produced `events` (if any), logged to
     * the local `commands` table in the SAME transaction. Order matches
     * `events`' own causal order when more than one command is passed
     * (e.g. `handleMulliganTimeout` synthesizing one `Mulligan` per
     * not-yet-mulliganed seat) — `cmdSeq` is assigned sequentially here,
     * independent of `serverSeq` (one command can produce zero or many
     * events, so the two counters are never expected to line up). */
    commands?: AppliedCommand[];
    /** Phase 6: set this match's Supabase flush status, in the SAME
     * transaction as whatever state change (if any) accompanies it. */
    flushStatus?: FlushStatus;
  }): { fromSeq: number; toSeq: number } {
    return this.ctx.storage.transactionSync(() => {
      const kv = this.ctx.storage.kv;

      let timersToWrite = input.timers;
      let flushStatusToWrite = input.flushStatus;

      // FINDING 3: the moment `matchState` transitions to `gameOver`,
      // durably mark the flush as `pending` and arm `flushRetryAt` for
      // "now" — in this SAME transaction, before this function (or its
      // caller) ever does anything async. This is what makes the match
      // survive a DO eviction between here and the `waitUntil`-scheduled
      // `attemptFlush` call `broadcastEvents` makes right after: even if
      // that background task never runs, `scheduleNextAlarm()` (called
      // synchronously, still within this same message-handler
      // invocation, right after this write commits) persists a real
      // `ctx.storage.setAlarm` for this already-due deadline, which the
      // platform will fire independently of this isolate's survival.
      // Only does this when nothing already set a `flushStatus` for this
      // write AND no flush has been recorded yet at all — never
      // overwrites a `succeeded`/`failed`/in-progress `pending` record
      // that a real flush attempt already produced.
      if (input.matchState?.phase === "gameOver" && !flushStatusToWrite) {
        const existing = kv.get<FlushStatus>("flushStatus");
        if (!existing) {
          flushStatusToWrite = { state: "pending", attempts: 0 };
          const timersBase = timersToWrite ?? this.getTimers();
          timersBase.flushRetryAt = Date.now();
          timersToWrite = timersBase;
        }
      }

      if (input.meta) kv.put("meta", input.meta);
      if (input.seats) kv.put("seats", input.seats);
      if (timersToWrite) kv.put("timers", timersToWrite);
      if (input.matchState) kv.put("matchState", input.matchState);
      if (flushStatusToWrite) kv.put("flushStatus", flushStatusToWrite);

      const commands = input.commands ?? [];
      if (commands.length > 0) {
        let cmdSeq = kv.get<number>("nextCmdSeq") ?? 0;
        for (const applied of commands) {
          this.sql.exec(
            "INSERT INTO commands (cmdSeq, playerId, json) VALUES (?, ?, ?)",
            cmdSeq,
            applied.playerId,
            JSON.stringify(applied.command),
          );
          cmdSeq += 1;
        }
        kv.put("nextCmdSeq", cmdSeq);
      }

      const events = input.events ?? [];
      const start = kv.get<number>("nextServerSeq") ?? 0;
      let seq = start;
      for (const event of events) {
        const playerVisibility =
          event.type === "CardDrawn" ? event.playerId : "public";
        this.sql.exec(
          "INSERT INTO events (serverSeq, playerVisibility, json) VALUES (?, ?, ?)",
          seq,
          playerVisibility,
          JSON.stringify(event),
        );
        seq += 1;
      }
      if (events.length > 0) kv.put("nextServerSeq", seq);
      return { fromSeq: start, toSeq: seq - 1 };
    });
  }

  // --- HTTP entry point (seed + WebSocket upgrade) --------------------

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/internal/seed" && request.method === "POST") {
      return this.handleSeed(request);
    }
    if (url.pathname === "/internal/ws") {
      return this.handleWebSocketUpgrade(request);
    }
    return new Response("not found", { status: 404 });
  }

  private async handleSeed(request: Request): Promise<Response> {
    if (this.tryGetMeta()) {
      return new Response(JSON.stringify({ ok: true, alreadySeeded: true }), {
        status: 200,
      });
    }

    // Finding 5: schema creation happens HERE, on first seed — not in the
    // constructor — so a `MatchRoom` instance constructed only to check
    // "does this match exist" (an unseeded/bogus matchId) never creates
    // this table.
    this.ensureSchema();

    const body = (await request.json()) as SeedRequestBody;
    const source = getContentSource(this.env);
    const derivedDefinitions = body.derivedDefinitions ?? {};
    const engineCtx: EngineContext = {
      content: buildContentRegistry(source, Object.values(derivedDefinitions)),
    };

    const created = createMatch(
      {
        matchId: body.matchId,
        seed: body.seed,
        contentVersion: source.contentVersion,
        players: body.players,
      },
      engineCtx,
    );

    const meta: MatchMeta = {
      matchId: body.matchId,
      playerIds: [body.players[0].id, body.players[1].id],
      seed: body.seed,
      contentVersion: source.contentVersion,
      deckSnapshot: {
        [body.players[0].id]: body.players[0].deck,
        [body.players[1].id]: body.players[1].deck,
      },
      createdAt: Date.now(),
      derivedDefinitions,
    };

    const seats: Seats = {};
    for (const p of body.players) {
      seats[p.id] = {
        playerId: p.id,
        usedJtis: [],
        lastAppliedClientSeq: -1,
        connected: false,
        consecutiveTimeouts: 0,
      };
    }

    const timers = emptyTimers();
    timers.roomExpiryAt = Date.now() + ROOM_EXPIRY_MS;
    // The match starts in the mulligan phase (finding 8) — the deadline is
    // set here, up front, rather than waiting for a later
    // `refreshTimersAfterStateChange` call to notice.
    timers.mulliganDeadlineAt = Date.now() + MULLIGAN_TIMEOUT_MS;

    this.atomicWrite({
      meta,
      seats,
      timers,
      matchState: created.state,
      events: created.events,
    });
    await this.scheduleNextAlarm();

    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }

  /**
   * Completes a WebSocket upgrade for one seat. Called by the Worker
   * router (`index.ts`) only after it has already verified the caller's
   * IDENTITY token (finding 1 — `X-GoM-Player-Id` below is that verified
   * identity's player id, never a client-supplied value) and, for a fresh
   * `ticket` connect, the ticket's HMAC signature/expiry/match-and-seat
   * match (`auth/ticket.ts::verifyTicket`) — this method enforces the
   * STATEFUL parts only this DO instance can know: seeded-ness, single-use
   * `jti`, "has this seat ever connected before" (finding 3's replacement
   * for a separate reconnect-token check), and seat eviction.
   */
  private async handleWebSocketUpgrade(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }

    const playerId = request.headers.get("X-GoM-Player-Id");
    const kind = request.headers.get("X-GoM-Credential-Kind");
    if (!playerId || (kind !== "ticket" && kind !== "reconnect")) {
      return new Response("missing credential headers", { status: 400 });
    }

    // Finding 5: an unseeded (or entirely bogus) matchId 404s here,
    // BEFORE any storage write — `tryGetMeta`/`ensureSchema` are never
    // both reached for a match that was never seeded.
    const meta = this.tryGetMeta();
    if (!meta) return new Response("match not found", { status: 404 });
    if (!meta.playerIds.includes(playerId)) {
      return new Response("unknown seat", { status: 404 });
    }

    const seats = this.getSeats();
    const seat = seats[playerId]!;

    if (kind === "ticket") {
      const jti = request.headers.get("X-GoM-Jti");
      if (!jti) return new Response("missing jti", { status: 400 });
      if (seat.usedJtis.includes(jti)) {
        return new Response("ticket already used", { status: 409 });
      }
      seat.usedJtis.push(jti);
    } else {
      // Finding 3: reconnect no longer presents a separate bearer token —
      // the identity token that authenticated this request IS the
      // credential, checked (by the Worker, before forwarding) against
      // the same seat this DO already knows about. The one thing left to
      // gate here is "has this seat ever actually connected" — a
      // "reconnect" to a seat that has never redeemed a ticket has
      // nothing to reconnect to.
      if (seat.usedJtis.length === 0) {
        return new Response(
          "seat has never connected; connect with a ticket first",
          { status: 401 },
        );
      }
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    // Evict any existing socket for this seat AFTER accepting the new one
    // (not before): `acceptWebSocket` registers `server` under the tag
    // immediately, so by the time the old socket's `webSocketClose` fires
    // it already sees a live replacement and skips starting a disconnect
    // grace timer for a seat that never actually went dark. Eviction is
    // scoped to the SAME identity/seat only — a different identity can
    // never reach this branch for someone else's seat, because the
    // Worker's identity check (finding 1) already tied `playerId` to the
    // verified caller before this method ever ran.
    const previous = this.ctx.getWebSockets(`${SEAT_TAG_PREFIX}${playerId}`);
    this.ctx.acceptWebSocket(server, [`${SEAT_TAG_PREFIX}${playerId}`]);
    for (const old of previous) {
      try {
        old.close(4001, "replaced by a newer connection");
      } catch {
        // Already gone — nothing to do.
      }
    }

    seat.connected = true;
    seats[playerId] = seat;

    const timers = this.getTimers();
    delete timers.disconnectGraceAt[playerId];
    this.atomicWrite({ seats, timers });
    await this.scheduleNextAlarm();

    const state = this.getMatchState();
    const playerView = buildView(state, playerId, this.getEngineContext());
    // Residual 6: no clamp — see `highWaterMark`'s and `broadcastEvents`'s
    // doc comments for why `Math.max(0, ...)` here would reintroduce the
    // "no events yet" (`-1`) vs. "one event at serverSeq 0" ambiguity.
    // Stage 4b1: `deadlineAt`/`lastAppliedClientSeq` — see
    // `serverMessage.ts`'s doc comments on both fields. `timers` here is
    // the SAME read this method already did above (to clear this seat's
    // `disconnectGraceAt` entry), reused rather than re-read from storage.
    const welcome: ServerMessage = {
      type: "welcome",
      v: PROTOCOL_VERSION,
      serverSeq: this.highWaterMark(),
      view: playerView,
      deadlineAt: currentPhaseDeadline(state.phase, timers),
      lastAppliedClientSeq: seat.lastAppliedClientSeq,
      definitions: this.derivedDefinitionsField(),
    };
    server.send(JSON.stringify(welcome));

    // Finding 2: the 101 response must echo a `Sec-WebSocket-Protocol` —
    // browsers refuse a WebSocket upgrade whose response doesn't confirm
    // one of the subprotocols the client offered.
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": `gom.v${PROTOCOL_VERSION}` },
    });
  }

  // --- WebSocket Hibernation API handlers ------------------------------

  async webSocketMessage(
    ws: WebSocket,
    raw: string | ArrayBuffer,
  ): Promise<void> {
    const seatPlayerId = this.seatFor(ws);
    if (!seatPlayerId) {
      ws.close(1011, "no seat tag on this socket");
      return;
    }

    // Residual 2 (finding 6's own gap): the per-seat token bucket is now
    // the FIRST gate on every inbound frame, before this frame is even
    // sized/decoded/classified. Previously `{type:"since"}`/`{type:
    // "resync"}` requests were dispatched further down, BEFORE this check
    // ever ran — a flood of either cost nothing, completely bypassing the
    // budget that every other frame (including oversized ones, below) was
    // already subject to. There is no validated `ClientMessage` yet at
    // this point, so no real `clientSeq` to attach the rejection to
    // (`sendRejected`'s `clientSeq` is optional for exactly this reason —
    // see `@gom/protocol`'s `RejectedMessageSchema` doc comment).
    if (!this.messageLimiter.tryConsume(seatPlayerId)) {
      this.sendRejected(
        seatPlayerId,
        undefined,
        "RATE_LIMITED",
        "Too many messages; slow down.",
      );
      this.recordAbuse(ws, seatPlayerId);
      return;
    }

    // Finding 6: reject oversized frames before they're even decoded.
    const byteLength =
      typeof raw === "string"
        ? new TextEncoder().encode(raw).length
        : raw.byteLength;
    if (byteLength > MAX_FRAME_BYTES) {
      this.sendRejected(
        seatPlayerId,
        undefined,
        "FRAME_TOO_LARGE",
        `frame exceeds the ${MAX_FRAME_BYTES}-byte limit`,
      );
      this.recordAbuse(ws, seatPlayerId);
      return;
    }

    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      this.sendRejected(
        seatPlayerId,
        undefined,
        "MALFORMED_MESSAGE",
        "malformed JSON",
      );
      return;
    }

    const since = SinceRequestSchema.safeParse(json);
    if (since.success) {
      this.handleSinceRequest(seatPlayerId, since.data.lastSeenSeq);
      return;
    }

    const resync = ResyncRequestSchema.safeParse(json);
    if (resync.success) {
      this.handleResyncRequest(seatPlayerId);
      return;
    }

    const versionOnly = ClientMessageVersionOnlySchema.safeParse(json);
    if (!versionOnly.success || versionOnly.data.v !== PROTOCOL_VERSION) {
      this.sendRejected(
        seatPlayerId,
        undefined,
        "PROTOCOL_VERSION_MISMATCH",
        `unsupported protocol version (server is v${PROTOCOL_VERSION})`,
      );
      return;
    }

    const parsed = ClientMessageSchema.safeParse(json);
    if (!parsed.success) {
      this.sendRejected(
        seatPlayerId,
        undefined,
        "MALFORMED_MESSAGE",
        "malformed client message",
      );
      return;
    }
    const clientMessage = parsed.data;

    const meta = this.getMeta();
    if (clientMessage.matchId !== meta.matchId) {
      this.sendRejected(
        seatPlayerId,
        clientMessage.clientSeq,
        "MATCH_NOT_FOUND",
        "message addressed to a different match",
      );
      return;
    }

    // Finding 4: `Timeout`/`Abort` are server-only — the alarm handlers
    // below are the ONLY legitimate callers of `applyCommand` with either.
    // `AbortCommand` has no `playerId` field at all, so this check must
    // run BEFORE the `command.playerId` access a few lines down.
    if (
      clientMessage.command.type === "Timeout" ||
      clientMessage.command.type === "Abort"
    ) {
      this.sendRejected(
        seatPlayerId,
        clientMessage.clientSeq,
        "SERVER_ONLY_COMMAND",
        `"${clientMessage.command.type}" may only be issued by the server.`,
      );
      return;
    }

    if (clientMessage.command.playerId !== seatPlayerId) {
      this.sendRejected(
        seatPlayerId,
        clientMessage.clientSeq,
        "WRONG_SEAT",
        "This command was signed for a different seat.",
      );
      return;
    }

    await this.applyClientCommand(seatPlayerId, clientMessage);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleSeatSocketGone(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleSeatSocketGone(ws);
  }

  private seatFor(ws: WebSocket): PlayerId | null {
    const tags = this.ctx.getTags(ws);
    const seatTag = tags.find((t) => t.startsWith(SEAT_TAG_PREFIX));
    return seatTag ? seatTag.slice(SEAT_TAG_PREFIX.length) : null;
  }

  /** Finding 6: an oversized frame or a rate-limit violation is one
   * "abuse strike"; the socket is closed (4008) once strikes reach
   * `MAX_ABUSE_STRIKES`. Strikes are per-seat and reset only by a fresh
   * connection (a new `MatchRoom` message-handler lifetime for that
   * socket) — deliberately not persisted to storage, since this is a
   * liveness/abuse concern, not game state. */
  private recordAbuse(ws: WebSocket, playerId: PlayerId): void {
    const count = (this.abuseStrikes.get(playerId) ?? 0) + 1;
    this.abuseStrikes.set(playerId, count);
    if (count >= MAX_ABUSE_STRIKES) {
      try {
        ws.close(4008, "repeated protocol abuse");
      } catch {
        // Already gone — nothing to do.
      }
    }
  }

  private async handleSeatSocketGone(ws: WebSocket): Promise<void> {
    const playerId = this.seatFor(ws);
    if (!playerId) return;

    // If another socket is still registered for this seat (the eviction
    // path closes the OLD socket after the NEW one is already accepted —
    // see `handleWebSocketUpgrade`), this close doesn't represent the seat
    // actually going dark, so no disconnect grace should start.
    const remaining = this.ctx.getWebSockets(`${SEAT_TAG_PREFIX}${playerId}`);
    if (remaining.length > 0) return;

    const seats = this.getSeats();
    const seat = seats[playerId];
    if (seat) {
      seat.connected = false;
      seats[playerId] = seat;
      this.atomicWrite({ seats });
    }

    const state = this.getMatchState();
    if (state.phase === "gameOver") return;

    const timers = this.getTimers();
    timers.disconnectGraceAt[playerId] = Date.now() + DISCONNECT_GRACE_MS;
    this.atomicWrite({ timers });
    await this.scheduleNextAlarm();
  }

  // --- Command application + broadcast --------------------------------

  private async applyClientCommand(
    playerId: PlayerId,
    clientMessage: ClientMessage,
  ): Promise<void> {
    const seats = this.getSeats();
    const seat = seats[playerId]!;

    // Finding 12: `clientSeq` handling is now exact, not "any value
    // greater than last applied":
    //   - exactly `lastAppliedClientSeq`      -> a harmless retry of the
    //     already-applied command; ack with a distinct `duplicate`
    //     message (never re-run `applyCommand`), sent ONLY to the sender.
    //   - less than `lastAppliedClientSeq`    -> `STALE_SEQ`, sender only.
    //   - more than `lastAppliedClientSeq + 1` -> `FUTURE_SEQ`, sender
    //     only. Previously ANY larger value was accepted and adopted as
    //     the new `lastAppliedClientSeq` — a client that jumped its
    //     counter ahead (bug or malice) permanently locked its own seat,
    //     since every subsequent, correctly-numbered command would look
    //     "stale" forever after.
    //   - exactly `lastAppliedClientSeq + 1`  -> the only value that gets
    //     applied.
    if (clientMessage.clientSeq === seat.lastAppliedClientSeq) {
      this.sendToSeat(playerId, {
        type: "duplicate",
        v: PROTOCOL_VERSION,
        clientSeq: clientMessage.clientSeq,
      });
      return;
    }
    if (clientMessage.clientSeq < seat.lastAppliedClientSeq) {
      this.sendRejected(
        playerId,
        clientMessage.clientSeq,
        "STALE_SEQ",
        `clientSeq ${clientMessage.clientSeq} is older than the last applied (${seat.lastAppliedClientSeq}).`,
      );
      return;
    }
    if (clientMessage.clientSeq > seat.lastAppliedClientSeq + 1) {
      this.sendRejected(
        playerId,
        clientMessage.clientSeq,
        "FUTURE_SEQ",
        `clientSeq ${clientMessage.clientSeq} skips ahead of the next expected value (${seat.lastAppliedClientSeq + 1}).`,
      );
      return;
    }

    const state = this.getMatchState();
    const engineCtx = this.getEngineContext();
    const result = applyCommand(state, clientMessage.command, engineCtx);

    if (!result.ok) {
      this.sendRejected(
        playerId,
        clientMessage.clientSeq,
        result.error.code,
        result.error.message,
      );
      return;
    }

    seat.consecutiveTimeouts = 0;
    seat.lastAppliedClientSeq = clientMessage.clientSeq;
    seats[playerId] = seat;

    // Residual 6: derive the post-command timers from `result.state`
    // BEFORE persisting anything, and hand them straight to
    // `broadcastEvents` so they land in the SAME `atomicWrite` as
    // `seats`/`matchState`/`events` — never a separate write after the
    // fact (see `deriveTimersAfterStateChange`'s and `atomicWrite`'s doc
    // comments for why that used to be a bug).
    const timers = this.deriveTimersAfterStateChange(result.state);
    this.broadcastEvents(
      result.events,
      seats,
      result.state,
      { playerId, clientSeq: clientMessage.clientSeq },
      timers,
      [{ playerId, command: clientMessage.command }],
    );
    await this.scheduleNextAlarm();
  }

  /**
   * Persists `matchState`/`seats`/`timers` and the new `events` in ONE
   * `atomicWrite` (finding 13, residual 6), then broadcasts the per-seat-
   * projected events. `ackFor` (finding 12) is used ONLY to decide which
   * recipient's copy of THIS SAME broadcast carries `ackClientSeq` — every
   * seat still receives the real game events (an opponent needs to know a
   * turn ended), just never a spurious empty "events" message the way the
   * old duplicate-ack path used to send (see `applyClientCommand`'s
   * `duplicate` branch, which now never calls this function at all).
   * `timers`, when passed, is whatever `deriveTimersAfterStateChange`
   * computed from `matchState` BEFORE this call — bundling it into the
   * same transaction as `matchState` itself is the residual 6 fix: the
   * old code persisted timers in a SEPARATE, LATER `atomicWrite` call
   * after this one, so `matchState` and `timers` could be observed
   * (however briefly) out of sync with each other.
   */
  private broadcastEvents(
    rawEvents: MatchEvent[],
    seats: Seats,
    matchState: MatchState,
    ackFor?: { playerId: PlayerId; clientSeq: number },
    timers?: MatchTimers,
    commands?: AppliedCommand[],
  ): void {
    const { toSeq } = this.atomicWrite({
      seats,
      matchState,
      events: rawEvents,
      timers,
      commands,
    });
    // Residual 6: never clamp to 0 — `toSeq` is only ever negative (`-1`)
    // when `rawEvents` was empty and nothing had been written before this
    // call, i.e. genuinely "no events exist yet". Clamping it to `0` made
    // that indistinguishable from "one event exists, at serverSeq 0" on
    // the wire (`@gom/protocol`'s `EventsMessageSchema.serverSeq` now
    // allows `-1` for exactly this reason).
    const serverSeq = toSeq;
    const meta = this.getMeta();
    // Stage 4b1: `deadlineAt` — see `serverMessage.ts`'s doc comment.
    // `timers` is whatever THIS broadcast's caller already derived (via
    // `deriveTimersAfterStateChange`) and persisted in the SAME
    // `atomicWrite` just above; falling back to a fresh `this.getTimers()`
    // read only for the (currently unreached, but not type-guaranteed)
    // case of a caller that didn't pass one.
    const deadlineAt = currentPhaseDeadline(
      matchState.phase,
      timers ?? this.getTimers(),
    );

    for (const playerId of meta.playerIds) {
      const projected = projectEvents(rawEvents, playerId);
      const msg: ServerMessage = {
        type: "events",
        v: PROTOCOL_VERSION,
        serverSeq,
        ackClientSeq:
          ackFor && ackFor.playerId === playerId ? ackFor.clientSeq : undefined,
        events: projected,
        deadlineAt,
      };
      this.sendToSeat(playerId, msg);
    }

    // Phase 6: fire-and-forget persistence, AFTER the players' own
    // events are already sent above — never block a real player's
    // MatchEnded delivery on a Supabase round-trip. `waitUntil` keeps the
    // DO alive long enough for the attempt to finish without the caller
    // (a WebSocket message handler or alarm) awaiting it.
    if (matchState.phase === "gameOver") {
      this.ctx.waitUntil(this.attemptFlush());
    }
  }

  private sendToSeat(playerId: PlayerId, msg: ServerMessage): void {
    const sockets = this.ctx.getWebSockets(`${SEAT_TAG_PREFIX}${playerId}`);
    const json = JSON.stringify(msg);
    for (const ws of sockets) {
      try {
        ws.send(json);
      } catch {
        // Socket is gone; `webSocketClose`/`webSocketError` handles the
        // resulting disconnect-grace bookkeeping separately.
      }
    }
  }

  /** `clientSeq` is `undefined` for the transport-level rejections that
   * fire before a validated `ClientMessage` exists to read a real one off
   * of: `RATE_LIMITED` (residual 2 — now checked before the frame is even
   * sized or decoded), `FRAME_TOO_LARGE`, `MALFORMED_MESSAGE`, and
   * `PROTOCOL_VERSION_MISMATCH` (residual 5). See `@gom/protocol`'s
   * `RejectedMessageSchema` doc comment. Every other `RejectedCode`
   * (engine rejections, `WRONG_SEAT`, `MATCH_NOT_FOUND`, `STALE_SEQ`/
   * `FUTURE_SEQ`, `SERVER_ONLY_COMMAND`) still passes the sender's real
   * `clientSeq`. */
  private sendRejected(
    playerId: PlayerId,
    clientSeq: number | undefined,
    code: RejectedCode,
    reason: string,
  ): void {
    this.sendToSeat(playerId, {
      type: "rejected",
      v: PROTOCOL_VERSION,
      clientSeq,
      code,
      reason,
    });
  }

  private handleSinceRequest(playerId: PlayerId, lastSeenSeq: number): void {
    const cursor = this.sql.exec<{ serverSeq: number; json: string }>(
      "SELECT serverSeq, json FROM events WHERE serverSeq > ? ORDER BY serverSeq ASC",
      lastSeenSeq,
    );
    const rows = cursor.toArray();

    if (rows.length === 0) {
      // Residual 6: send the real high-water mark, including a genuine
      // `-1` for "no events exist at all" — never clamped to `0`, which
      // would be indistinguishable on the wire from "you're caught up
      // through serverSeq 0".
      this.sendToSeat(playerId, {
        type: "events",
        v: PROTOCOL_VERSION,
        serverSeq: this.highWaterMark(),
        events: [],
      });
      return;
    }

    const rawEvents = rows.map((r) => JSON.parse(r.json) as MatchEvent);
    const projected = projectEvents(rawEvents, playerId);
    const lastSeq = rows[rows.length - 1]!.serverSeq;
    this.sendToSeat(playerId, {
      type: "events",
      v: PROTOCOL_VERSION,
      serverSeq: lastSeq,
      events: projected,
    });
  }

  private handleResyncRequest(playerId: PlayerId): void {
    const state = this.getMatchState();
    const playerView = buildView(state, playerId, this.getEngineContext());
    // Residual 6: same no-clamp fix as `handleSinceRequest`.
    this.sendToSeat(playerId, {
      type: "resync",
      v: PROTOCOL_VERSION,
      serverSeq: this.highWaterMark(),
      view: playerView,
      // Stage 4b1: `deadlineAt` — see `serverMessage.ts`'s doc comment.
      deadlineAt: currentPhaseDeadline(state.phase, this.getTimers()),
      definitions: this.derivedDefinitionsField(),
    });
  }

  /** `undefined` when this match has no pending-card derived definitions
   * at all (the common case) — see `serverMessage.ts`'s
   * `derivedDefinitionsField` doc comment for why "sent only when
   * non-empty" is the wire contract, rather than always sending `{}`. */
  private derivedDefinitionsField():
    Record<string, CardDefinition> | undefined {
    const derived = this.tryGetMeta()?.derivedDefinitions;
    return derived && Object.keys(derived).length > 0 ? derived : undefined;
  }

  // --- Timers (one alarm, earliest-deadline record) --------------------

  /**
   * Pure computation, no storage write: derives the timers that should be
   * in effect once `state` is persisted. Residual 6: this USED to be
   * `refreshTimersAfterStateChange`, which read timers, mutated them, AND
   * wrote them via its own separate `atomicWrite` call — always AFTER
   * whichever `broadcastEvents` call had just persisted the `matchState`
   * these timers are derived from. Two separate transactions for one
   * logical state transition meant `matchState` and `timers` could (even
   * if only for the current synchronous turn) be observed out of sync;
   * every call site below now calls this FIRST, then hands the result to
   * `broadcastEvents` (or its own `atomicWrite`) so timers commit in the
   * SAME transaction as the state they were derived from.
   *
   * `base`, when passed, is the starting point to mutate instead of a
   * fresh `this.getTimers()` read — callers that need to clear a field
   * (e.g. `disconnectGraceAt[playerId]`) BEFORE the phase-based logic
   * below runs pass their own pre-mutated copy so that clearing and the
   * phase-based update land in the same returned object (and therefore
   * the same eventual write) instead of two.
   */
  private deriveTimersAfterStateChange(
    state: MatchState,
    base: MatchTimers = this.getTimers(),
  ): MatchTimers {
    const timers = base;
    if (state.phase === "gameOver") {
      timers.turnTimeoutAt = null;
      timers.disconnectGraceAt = {};
      timers.mulliganDeadlineAt = null;
    } else if (state.phase === "main") {
      timers.turnTimeoutAt = Date.now() + TURN_TIMEOUT_MS;
      timers.mulliganDeadlineAt = null;
    } else {
      // Mulligan phase: no per-turn timer (per the plan, the turn timer
      // is a `main`-phase concept — `EndTurn` isn't even legal during
      // mulligan). Finding 8: set the ONE mulligan-phase deadline the
      // first time this is observed (never reset it on a second call
      // while still in mulligan — e.g. after only one of the two seats
      // has mulliganed so far).
      timers.turnTimeoutAt = null;
      if (timers.mulliganDeadlineAt === null) {
        timers.mulliganDeadlineAt = Date.now() + MULLIGAN_TIMEOUT_MS;
      }
    }
    return timers;
  }

  private async scheduleNextAlarm(): Promise<void> {
    const timers = this.getTimers();
    const deadline = nextDeadline(timers);
    if (deadline === null) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(deadline);
    }
  }

  async alarm(): Promise<void> {
    const timers = this.getTimers();
    const next = earliestTimer(timers);
    if (!next) return;

    if (next.kind === "turnTimeout") {
      await this.handleTurnTimeout();
    } else if (next.kind === "disconnectGrace") {
      await this.handleDisconnectGrace(next.playerId);
    } else if (next.kind === "mulliganTimeout") {
      await this.handleMulliganTimeout();
    } else if (next.kind === "flushRetry") {
      // Phase 6: the alarm-driven half of the retry loop — `attemptFlush`
      // itself is also invoked directly (via `waitUntil`) right after a
      // `MatchEnded` broadcast; this branch is what makes a FAILED first
      // attempt actually retry later without anything else poking the DO.
      await this.attemptFlush();
    } else {
      await this.handleRoomExpiry();
    }
  }

  private async handleTurnTimeout(): Promise<void> {
    const state = this.getMatchState();
    if (state.phase !== "main") {
      // Stale timer (e.g. the match ended by other means already) —
      // clear it and move on to whatever's next.
      const timers = this.getTimers();
      timers.turnTimeoutAt = null;
      this.atomicWrite({ timers });
      await this.scheduleNextAlarm();
      return;
    }

    const timedOutPlayerId = state.activePlayerId;
    const engineCtx = this.getEngineContext();
    const result = applyCommand(
      state,
      { type: "EndTurn", playerId: timedOutPlayerId },
      engineCtx,
    );
    if (!result.ok) {
      const timers = this.getTimers();
      timers.turnTimeoutAt = null;
      this.atomicWrite({ timers });
      await this.scheduleNextAlarm();
      return;
    }

    const seats = this.getSeats();
    const seat = seats[timedOutPlayerId]!;
    seat.consecutiveTimeouts += 1;
    seats[timedOutPlayerId] = seat;

    // Residual 6: derive+persist timers atomically with EACH state write
    // below, from whichever state that particular write is committing —
    // not once, at the end, from whatever `finalState` ends up being.
    const timersAfterEndTurn = this.deriveTimersAfterStateChange(result.state);
    this.broadcastEvents(
      result.events,
      seats,
      result.state,
      undefined,
      timersAfterEndTurn,
      [
        {
          playerId: timedOutPlayerId,
          command: { type: "EndTurn", playerId: timedOutPlayerId },
        },
      ],
    );

    if (
      seat.consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS &&
      result.state.phase !== "gameOver"
    ) {
      // Finding 4: a real `Timeout` command, not a `Concede` whose
      // `reason` gets hand-relabeled afterward.
      const timeoutResult = applyCommand(
        result.state,
        { type: "Timeout", playerId: timedOutPlayerId },
        engineCtx,
      );
      if (timeoutResult.ok) {
        seat.consecutiveTimeouts = 0;
        const seatsAfterTimeout = this.getSeats();
        seatsAfterTimeout[timedOutPlayerId] = seat;
        // `deriveTimersAfterStateChange`'s default `base` re-reads
        // storage, which by now reflects `timersAfterEndTurn` (already
        // committed above) — this second derivation builds on top of
        // that, then commits its OWN result in the SAME `atomicWrite` as
        // `timeoutResult.state`.
        const timersAfterTimeout = this.deriveTimersAfterStateChange(
          timeoutResult.state,
        );
        this.broadcastEvents(
          timeoutResult.events,
          seatsAfterTimeout,
          timeoutResult.state,
          undefined,
          timersAfterTimeout,
          [
            {
              playerId: timedOutPlayerId,
              command: { type: "Timeout", playerId: timedOutPlayerId },
            },
          ],
        );
      }
    }

    await this.scheduleNextAlarm();
  }

  private async handleDisconnectGrace(playerId: PlayerId): Promise<void> {
    const state = this.getMatchState();
    if (state.phase === "gameOver") {
      const timers = this.getTimers();
      delete timers.disconnectGraceAt[playerId];
      this.atomicWrite({ timers });
      await this.scheduleNextAlarm();
      return;
    }

    const engineCtx = this.getEngineContext();
    const result = applyCommand(
      state,
      { type: "Concede", playerId },
      engineCtx,
    );
    if (!result.ok) {
      const timers = this.getTimers();
      delete timers.disconnectGraceAt[playerId];
      this.atomicWrite({ timers });
      await this.scheduleNextAlarm();
      return;
    }

    // Residual 6: clear THIS seat's grace deadline in the SAME base
    // object `deriveTimersAfterStateChange` then applies its phase-based
    // logic to — one derived `timers` value, committed in the SAME
    // `atomicWrite` as the `Concede`'s own `seats`/`matchState`/`events`.
    const seats = this.getSeats();
    const base = this.getTimers();
    delete base.disconnectGraceAt[playerId];
    const timers = this.deriveTimersAfterStateChange(result.state, base);
    this.broadcastEvents(
      result.events,
      seats,
      result.state,
      undefined,
      timers,
      [{ playerId, command: { type: "Concede", playerId } }],
    );
    await this.scheduleNextAlarm();
  }

  /**
   * Finding 8: the mulligan phase previously had no timer at all. On
   * fire, synthesizes `Mulligan{keepInstanceIds: <that player's whole
   * current hand>}` (i.e. "keep everything") through `applyCommand` for
   * every player who still hasn't mulliganed — never both players'
   * commands squashed into one `applyCommand` call, since each is its own
   * legal transition applied in sequence, same as any other multi-command
   * broadcast in this file.
   */
  private async handleMulliganTimeout(): Promise<void> {
    // Residual 6: clear `mulliganDeadlineAt` in the SAME base object the
    // post-loop `deriveTimersAfterStateChange` call mutates further below
    // — one derived value, one eventual write, instead of clearing it
    // here via its own `atomicWrite` and re-deriving/re-writing again
    // after the loop.
    const base = this.getTimers();
    base.mulliganDeadlineAt = null;

    const state = this.getMatchState();
    if (state.phase !== "mulligan") {
      this.atomicWrite({ timers: base });
      await this.scheduleNextAlarm();
      return;
    }

    const engineCtx = this.getEngineContext();
    let currentState = state;
    const allEvents: MatchEvent[] = [];
    const allCommands: AppliedCommand[] = [];
    for (const playerId of Object.keys(currentState.players)) {
      const player = currentState.players[playerId]!;
      if (player.hasMulliganed) continue;
      const keepInstanceIds = player.zones.hand.map((c) => c.instanceId);
      const command: Command = {
        type: "Mulligan",
        playerId,
        keepInstanceIds,
      };
      const result = applyCommand(currentState, command, engineCtx);
      if (result.ok) {
        currentState = result.state;
        allEvents.push(...result.events);
        allCommands.push({ playerId, command });
      }
    }

    const timers = this.deriveTimersAfterStateChange(currentState, base);
    if (allEvents.length > 0) {
      const seats = this.getSeats();
      this.broadcastEvents(
        allEvents,
        seats,
        currentState,
        undefined,
        timers,
        allCommands,
      );
    } else {
      // No seat actually needed mulliganing (a stale alarm) — nothing to
      // broadcast, but the cleared/derived timers still need to land.
      this.atomicWrite({ timers });
    }
    await this.scheduleNextAlarm();
  }

  private async handleRoomExpiry(): Promise<void> {
    const base = this.getTimers();
    base.roomExpiryAt = null;

    const state = this.getMatchState();
    if (state.phase === "gameOver") {
      this.atomicWrite({ timers: base });
      // FINDING 3: a gameOver room can still have a flush that never
      // completed — the DO may have been evicted between the MatchEnded
      // transition's own `waitUntil`-scheduled `attemptFlush` and that
      // task actually running, or the synchronous alarm write that
      // followed it never made it to the platform before eviction. The
      // room-expiry alarm is this match's own last remaining durable
      // wakeup (a 2-hour ceiling that exists specifically as an
      // abandonment backstop), so it doubles as a flush safety net
      // instead of silently discarding a completed match's persistence
      // forever. `attemptFlush` itself is idempotent (its own `already`
      // check) and a no-op once `flushStatus.state` is `succeeded` or
      // `failed`, so calling it here unconditionally whenever a flush
      // might still be outstanding is always safe.
      const flushStatus = this.ctx.storage.kv.get<FlushStatus>("flushStatus");
      if (!flushStatus || flushStatus.state === "pending") {
        await this.attemptFlush();
      } else {
        await this.scheduleNextAlarm();
      }
      return;
    }

    // Finding 10: a room that expires with no one at fault ends in a
    // no-fault DRAW (`Abort`), never a `Concede` blaming whoever happened
    // to be active — the previous behavior arbitrarily penalized
    // "whoever's turn it is" for a room simply timing out, which has
    // nothing to do with either player's actual conduct.
    const engineCtx = this.getEngineContext();
    const result = applyCommand(state, { type: "Abort" }, engineCtx);
    if (result.ok) {
      // Residual 6: `Abort` always lands the match in `gameOver`, so
      // `deriveTimersAfterStateChange` clears every remaining timer
      // (turn/disconnect-grace/mulligan) — not just `roomExpiryAt` — in
      // the SAME `atomicWrite` as the `Abort`'s own state/events/seats.
      const seats = this.getSeats();
      const timers = this.deriveTimersAfterStateChange(result.state, base);
      this.broadcastEvents(
        result.events,
        seats,
        result.state,
        undefined,
        timers,
        [{ playerId: null, command: { type: "Abort" } }],
      );
    } else {
      this.atomicWrite({ timers: base });
    }
    await this.scheduleNextAlarm();
  }

  // --- Phase 6: Supabase persistence flush -----------------------------

  /** `ended_at` must be stable across retries (a real wall-clock moment,
   * not "whenever this particular attempt happened to run") — captured
   * once, in KV, the first time `attemptFlush` runs for this match, and
   * reused on every subsequent retry. */
  private getOrSetMatchEndedAt(): number {
    const kv = this.ctx.storage.kv;
    const existing = kv.get<number>("matchEndedAt");
    if (existing !== undefined && existing !== null) return existing;
    const now = Date.now();
    kv.put("matchEndedAt", now);
    return now;
  }

  /** ROUND-3 FINDING N5: atomically (one synchronous `transactionSync`,
   * so no other `attemptFlush()` call can observe state in between)
   * claims this match's flush, transitioning `pending -> inflight` (or
   * claiming fresh if no status exists yet) with a new `attemptId`.
   * Returns `null` — nothing to do — if the stored status is already
   * terminal (`succeeded`/`failed`) OR already `inflight` (another call
   * currently owns this flush; this is the race this finding closes: the
   * SECOND of two concurrent `attemptFlush()` calls bails here instead of
   * making its own redundant/racing network call). */
  private claimFlushAttempt(): {
    attemptId: string;
    priorAttempts: number;
  } | null {
    return this.ctx.storage.transactionSync(() => {
      const kv = this.ctx.storage.kv;
      const current = kv.get<FlushStatus>("flushStatus");
      if (
        current &&
        (current.state === "succeeded" ||
          current.state === "failed" ||
          current.state === "inflight")
      ) {
        return null;
      }
      const priorAttempts = current?.state === "pending" ? current.attempts : 0;
      const attemptId = crypto.randomUUID();
      kv.put("flushStatus", {
        state: "inflight",
        attempts: priorAttempts,
        attemptId,
      });
      return { attemptId, priorAttempts };
    });
  }

  /** Releases a claim this same call made (back to `pending`, so a later
   * attempt can retry) WITHOUT ever having made a network call — used by
   * `attemptFlush`'s early-bail paths (finding N4). A no-op if the claim
   * was already superseded (defensive; not expected on this path since
   * nothing else can claim while `inflight`). */
  private releaseFlushClaim(attemptId: string, attempts: number): void {
    this.ctx.storage.transactionSync(() => {
      const kv = this.ctx.storage.kv;
      const current = kv.get<FlushStatus>("flushStatus");
      if (current?.state === "inflight" && current.attemptId === attemptId) {
        kv.put("flushStatus", { state: "pending", attempts });
      }
    });
  }

  /** ROUND-3 FINDING N5: applies a flush attempt's OUTCOME only if the
   * stored `flushStatus` is still `inflight` with the SAME `attemptId` —
   * i.e. nothing else already completed (or superseded) this claim while
   * the network call was in flight. `build()` is called only when the
   * check passes, so it's safe for it to read fresh timers right before
   * the atomic write. Returns whether the write was applied; a `false`
   * means this attempt's result was stale and is silently discarded —
   * exactly the case that used to let a late failure overwrite an
   * already-succeeded flush. */
  private tryCompleteFlush(
    attemptId: string,
    build: () => { timers?: MatchTimers; flushStatus: FlushStatus },
  ): boolean {
    return this.ctx.storage.transactionSync(() => {
      const kv = this.ctx.storage.kv;
      const current = kv.get<FlushStatus>("flushStatus");
      if (current?.state !== "inflight" || current.attemptId !== attemptId) {
        return false;
      }
      const { timers, flushStatus } = build();
      if (timers) kv.put("timers", timers);
      kv.put("flushStatus", flushStatus);
      return true;
    });
  }

  /**
   * Reads the match's meta + full local event/command log, builds the
   * Supabase-bound record, and attempts one flush via
   * `supabaseWriter.ts`. Idempotency has three independent layers:
   *
   *   1. Here: the `flushStatus` KV flag — once a prior attempt has
   *      TERMINATED (`succeeded` or `failed`), this returns immediately
   *      without making any network call at all (covers "a second
   *      MatchEnded cannot double-write": even if something calls this
   *      twice, e.g. a stale `waitUntil` racing a `flushRetry` alarm, the
   *      second call is a pure no-op once terminal). A `pending` status —
   *      set either by a prior failed attempt or, per finding 3, by the
   *      gameOver transition itself before any attempt has even run yet —
   *      does NOT short-circuit here; it's the "still trying" state.
   *   2. ROUND-3 FINDING N5: `claimFlushAttempt`/`tryCompleteFlush`'s
   *      `inflight` + `attemptId` claim — see `FlushStatus`'s doc
   *      comment. Closes the specific race layer 1 alone doesn't: two
   *      calls both observing `pending` before either has written back.
   *   3. In `supabaseWriter.ts`: every insert is `ON CONFLICT DO
   *      NOTHING` by primary key, so even a genuinely concurrent or
   *      retried network call that reaches Postgres twice never
   *      duplicates a row or double-counts `gom_player_stats` (that
   *      table is trigger-maintained off `gom_matches`' `complete`
   *      transition, which only ever fires once per match).
   *
   * FINDING 1 (terminal vs transient): a failure is classified via
   * `isTerminalFailure` (a real 4xx rejection of the row itself, e.g. a
   * CHECK-constraint violation) — terminal failures, and any failure once
   * `MAX_FLUSH_ATTEMPTS` has been reached, mark `flushStatus` `"failed"`
   * (code + attempts + an allowlisted error summary, finding N3) and stop
   * scheduling retries entirely. Everything else backs off exponentially
   * (capped at `FLUSH_MAX_BACKOFF_MS`) via this file's single-alarm
   * mechanism (`timers.flushRetryAt`) — never blocks or retries
   * synchronously in-request; always returns to let the DO go idle
   * between attempts.
   *
   * ROUND-3 FINDING N4: every return path — including the early bails
   * below — calls `scheduleNextAlarm()` before returning. This method is
   * reached from the `flushRetry` alarm branch (`alarm()`, which does
   * NOT itself re-schedule after calling this) and from
   * `handleRoomExpiry`'s safety-net call; either caller consuming a real
   * platform alarm without this re-arming it would silently drop every
   * later timer for this match (the room-expiry backstop included) the
   * moment this method took an early exit instead of running a full
   * attempt.
   */
  private async attemptFlush(): Promise<void> {
    const claim = this.claimFlushAttempt();
    if (!claim) {
      // Terminal (nothing left to do), or another call already owns this
      // flush (finding N5) — either way, this invocation still consumed
      // whatever alarm dispatched it (finding N4).
      await this.scheduleNextAlarm();
      return;
    }
    const { attemptId, priorAttempts } = claim;

    const state = this.getMatchState();
    if (state.phase !== "gameOver") {
      // Nothing to flush yet — release the claim so a later, real
      // attempt isn't blocked on this one forever.
      this.releaseFlushClaim(attemptId, priorAttempts);
      await this.scheduleNextAlarm();
      return;
    }

    const meta = this.getMeta();

    const eventRows = this.sql
      .exec<{ serverSeq: number; playerVisibility: string; json: string }>(
        "SELECT serverSeq, playerVisibility, json FROM events ORDER BY serverSeq ASC",
      )
      .toArray();
    const commandRows = this.sql
      .exec<{ cmdSeq: number; playerId: string | null; json: string }>(
        "SELECT cmdSeq, playerId, json FROM commands ORDER BY cmdSeq ASC",
      )
      .toArray();

    let endReason: MatchResultRecord["endReason"] | null = null;
    for (let i = eventRows.length - 1; i >= 0; i--) {
      const parsed = JSON.parse(eventRows[i]!.json) as MatchEvent;
      if (parsed.type === "MatchEnded") {
        endReason = parsed.reason;
        break;
      }
    }
    if (!endReason) {
      // Unreachable in practice — `phase` only ever becomes "gameOver" as
      // a direct result of a real `MatchEnded` event (the engine's own
      // sim invariants assert this) — but there is nothing sane to
      // persist without one, so bail rather than write a malformed row.
      // FINDING N4: still releases the claim and re-arms the alarm — a
      // silent `return` here used to drop the alarm entirely.
      console.error(
        `[gom-match] attemptFlush: match ${meta.matchId} is gameOver with ` +
          "no MatchEnded event in its local log; skipping flush.",
      );
      this.releaseFlushClaim(attemptId, priorAttempts);
      await this.scheduleNextAlarm();
      return;
    }

    const endedAt = this.getOrSetMatchEndedAt();

    const record: MatchResultRecord = {
      matchId: meta.matchId,
      contentVersion: meta.contentVersion,
      seed: meta.seed,
      playerIds: meta.playerIds,
      deckSnapshot: meta.deckSnapshot,
      winnerId: state.winnerId,
      endReason,
      turnCount: state.turnNumber,
      commandCount: commandRows.length,
      finalStateHash: hashState(state),
      startedAt: meta.createdAt,
      endedAt,
    };

    const events: PersistedEventRow[] = eventRows.map((r) => ({
      serverSeq: r.serverSeq,
      playerVisibility: r.playerVisibility,
      event: JSON.parse(r.json),
    }));
    const commands: PersistedCommandRow[] = commandRows.map((r) => ({
      cmdSeq: r.cmdSeq,
      playerId: r.playerId,
      command: JSON.parse(r.json),
    }));

    const writer = createSupabaseWriter(supabaseWriterConfigFromEnv(this.env));
    const result: FlushResult = await writer.flushMatch(
      record,
      events,
      commands,
    );

    if (result.ok) {
      const applied = this.tryCompleteFlush(attemptId, () => {
        const timers = this.getTimers();
        timers.flushRetryAt = null;
        return {
          timers,
          flushStatus: {
            state: "succeeded",
            flushedAt: Date.now(),
            attempts: priorAttempts + 1,
          },
        };
      });
      if (!applied) {
        // Finding N5: this attempt's claim was superseded (e.g. a
        // terminal failure from a differently-raced attempt already
        // landed) — its own successful result is discarded rather than
        // clobbering whatever the other attempt already committed.
        console.error(
          `[gom-match] attemptFlush: stale attempt for match ${meta.matchId} ` +
            "ignored a successful flush result (claim already superseded).",
        );
      }
      await this.scheduleNextAlarm();
      return;
    }

    const attempts = priorAttempts + 1;
    const terminal =
      isTerminalFailure(result) || attempts >= MAX_FLUSH_ATTEMPTS;

    // FINDING 2 / ROUND-3 FINDING N3: only an ALLOWLISTED {code, reason}
    // summary (never `result.error.message`, which can itself embed row
    // values even after `supabaseWriter.ts`'s own detail/hint stripping)
    // ever reaches a log line or `flushStatus`. Never log `result`
    // itself, `result.error.message`, or any raw response text.
    if (terminal) {
      const code =
        result.kind === "http" ? `HTTP_${result.status}` : "NETWORK_ERROR";
      const summary = summarizeFlushError(result.error);
      const applied = this.tryCompleteFlush(attemptId, () => {
        const timers = this.getTimers();
        timers.flushRetryAt = null;
        return {
          timers,
          flushStatus: { state: "failed", code, attempts, lastError: summary },
        };
      });
      if (applied) {
        console.error(
          `[gom-match] Supabase flush permanently failed for match ` +
            `${meta.matchId} after ${attempts} attempt(s): ${summary.code} ` +
            `(${summary.reason})`,
        );
      } else {
        console.error(
          `[gom-match] attemptFlush: stale attempt for match ${meta.matchId} ` +
            "ignored a permanent-failure result (claim already superseded).",
        );
      }
      await this.scheduleNextAlarm();
      return;
    }

    const backoff = Math.min(
      FLUSH_MAX_BACKOFF_MS,
      FLUSH_BASE_BACKOFF_MS * 2 ** (attempts - 1),
    );
    const summary = summarizeFlushError(result.error);
    const applied = this.tryCompleteFlush(attemptId, () => {
      const timers = this.getTimers();
      timers.flushRetryAt = Date.now() + backoff;
      return { timers, flushStatus: { state: "pending", attempts } };
    });
    if (applied) {
      console.error(
        `[gom-match] Supabase flush attempt ${attempts} failed for match ` +
          `${meta.matchId}: ${summary.code} (${summary.reason}). ` +
          `Retrying in ${backoff}ms.`,
      );
    } else {
      console.error(
        `[gom-match] attemptFlush: stale attempt for match ${meta.matchId} ` +
          "ignored a transient-failure result (claim already superseded).",
      );
    }
    await this.scheduleNextAlarm();
  }

  /** Finding 1: a DO-internal debug read of this match's flush status —
   * `succeeded`/`failed`(with the sanitized last error + attempt count)/
   * `pending`/`undefined` (nothing has ever run yet, e.g. still in
   * progress). Not wired to any public HTTP route (this match server has
   * no authenticated operator surface yet) — reachable today via the same
   * white-box `runInDurableObject` pattern this file's own test suite
   * already uses for other internals, and ready for a future admin route
   * to call directly once one exists. */
  debugGetFlushStatus(): FlushStatus | undefined {
    return this.ctx.storage.kv.get<FlushStatus>("flushStatus") ?? undefined;
  }
}
