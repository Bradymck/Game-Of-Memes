import { DurableObject } from "cloudflare:workers";
import {
  applyCommand,
  createMatch,
  projectEvents,
  view as buildView,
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
import { generateReconnectToken } from "../auth/ticket";
import { buildContentRegistry, getContentSource } from "../content/registry";
import type { Env } from "../env";
import {
  DISCONNECT_GRACE_MS,
  MAX_CONSECUTIVE_TIMEOUTS,
  ROOM_EXPIRY_MS,
  TURN_TIMEOUT_MS,
  earliestTimer,
  emptyTimers,
  nextDeadline,
  type MatchTimers,
} from "./timers";

export interface MatchMeta {
  matchId: string;
  playerIds: [PlayerId, PlayerId];
  seed: string;
  contentVersion: string;
  deckSnapshot: Record<PlayerId, string[]>;
  createdAt: number;
}

export interface SeatRecord {
  playerId: PlayerId;
  usedJtis: string[];
  reconnectToken: string | null;
  lastAppliedClientSeq: number;
  connected: boolean;
  consecutiveTimeouts: number;
}

export type Seats = Record<PlayerId, SeatRecord>;

export interface SeedRequestBody {
  matchId: string;
  seed: string;
  players: [{ id: PlayerId; deck: string[] }, { id: PlayerId; deck: string[] }];
}

const SEAT_TAG_PREFIX = "seat:";

/**
 * The authoritative match server. One `MatchRoom` instance per match
 * (`idFromName(matchId)`, minted by `Lobby` on both-ready — see `Lobby.
 * ts`/`index.ts`). SQLite-backed (`wrangler.toml`'s `new_sqlite_classes`
 * migration): the `events` table is real SQL (`serverSeq INTEGER PRIMARY
 * KEY`, queryable for reconnect tails); `meta`/`matchState`/`seats`/
 * `timers` use the same durable object's ordinary KV-shaped `storage.get/
 * put` — SQLite underneath either way, this split just matches each
 * shape's natural access pattern (point reads/writes vs. an append-only
 * queryable log).
 *
 * HARD RULE this file follows throughout: every game-rule decision comes
 * from `@gom/engine`'s `applyCommand`/`createMatch`/`view`/`projectEvents`
 * — this class never re-derives mana costs, legality, damage, or hidden-
 * info redaction. The one narrow, documented exception is the `reason`
 * relabel in `endMatchWithReason()` below (see its own comment).
 */
export class MatchRoom extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS events (
          serverSeq INTEGER PRIMARY KEY,
          playerVisibility TEXT NOT NULL,
          json TEXT NOT NULL
        )
      `);
    });
  }

  // --- Storage helpers -----------------------------------------------

  private async getMeta(): Promise<MatchMeta> {
    const meta = await this.ctx.storage.get<MatchMeta>("meta");
    if (!meta) throw new Error("MatchRoom: not seeded yet");
    return meta;
  }

  private async getSeats(): Promise<Seats> {
    const seats = await this.ctx.storage.get<Seats>("seats");
    if (!seats) throw new Error("MatchRoom: not seeded yet");
    return seats;
  }

  private async getMatchState(): Promise<MatchState> {
    const state = await this.ctx.storage.get<MatchState>("matchState");
    if (!state) throw new Error("MatchRoom: not seeded yet");
    return state;
  }

  private async getTimers(): Promise<MatchTimers> {
    return (await this.ctx.storage.get<MatchTimers>("timers")) ?? emptyTimers();
  }

  private async getNextServerSeq(): Promise<number> {
    return (await this.ctx.storage.get<number>("nextServerSeq")) ?? 0;
  }

  private getEngineContext(): EngineContext {
    const source = getContentSource(this.env);
    return { content: buildContentRegistry(source) };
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
    const existing = await this.ctx.storage.get("meta");
    if (existing) {
      return new Response(JSON.stringify({ ok: true, alreadySeeded: true }), {
        status: 200,
      });
    }

    const body = (await request.json()) as SeedRequestBody;
    const source = getContentSource(this.env);
    const engineCtx: EngineContext = { content: buildContentRegistry(source) };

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
    };

    const seats: Seats = {};
    for (const p of body.players) {
      seats[p.id] = {
        playerId: p.id,
        usedJtis: [],
        reconnectToken: null,
        lastAppliedClientSeq: -1,
        connected: false,
        consecutiveTimeouts: 0,
      };
    }

    const timers = emptyTimers();
    timers.roomExpiryAt = Date.now() + ROOM_EXPIRY_MS;

    await this.ctx.storage.put("meta", meta);
    await this.ctx.storage.put("seats", seats);
    await this.ctx.storage.put("timers", timers);
    await this.ctx.storage.put("nextServerSeq", 0);
    await this.ctx.storage.put("matchState", created.state);
    await this.appendEvents(created.events);
    await this.refreshTimersAfterStateChange(created.state);

    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }

  /**
   * Completes a WebSocket upgrade for one seat. Called by the Worker
   * router (`index.ts`) only after it has already checked `Origin` and,
   * for a fresh `ticket` connect, the ticket's HMAC signature + expiry
   * (`auth/ticket.ts::verifyTicket`) — this method is what enforces the
   * STATEFUL parts only this DO instance can know: single-use `jti`,
   * reconnect-token equality, and seat eviction.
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

    const meta = await this.getMeta();
    if (!meta.playerIds.includes(playerId)) {
      return new Response("unknown seat", { status: 404 });
    }

    const seats = await this.getSeats();
    const seat = seats[playerId]!;

    if (kind === "ticket") {
      const jti = request.headers.get("X-GoM-Jti");
      if (!jti) return new Response("missing jti", { status: 400 });
      if (seat.usedJtis.includes(jti)) {
        return new Response("ticket already used", { status: 409 });
      }
      seat.usedJtis.push(jti);
    } else {
      const presented = request.headers.get("X-GoM-Reconnect-Token");
      if (
        !presented ||
        !seat.reconnectToken ||
        presented !== seat.reconnectToken
      ) {
        return new Response("invalid reconnect token", { status: 401 });
      }
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    // Evict any existing socket for this seat AFTER accepting the new one
    // (not before): `acceptWebSocket` registers `server` under the tag
    // immediately, so by the time the old socket's `webSocketClose` fires
    // it already sees a live replacement and skips starting a disconnect
    // grace timer for a seat that never actually went dark.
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
    seat.reconnectToken = generateReconnectToken();
    seats[playerId] = seat;
    await this.ctx.storage.put("seats", seats);

    const timers = await this.getTimers();
    delete timers.disconnectGraceAt[playerId];
    await this.ctx.storage.put("timers", timers);
    await this.scheduleNextAlarm();

    const state = await this.getMatchState();
    const playerView = buildView(state, playerId, this.getEngineContext());
    const highWaterMark = Math.max(0, (await this.getNextServerSeq()) - 1);
    const welcome: ServerMessage = {
      type: "welcome",
      v: PROTOCOL_VERSION,
      serverSeq: highWaterMark,
      view: playerView,
      reconnectToken: seat.reconnectToken,
    };
    server.send(JSON.stringify(welcome));

    return new Response(null, { status: 101, webSocket: client });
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

    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      this.sendError(seatPlayerId, "malformed JSON");
      return;
    }

    const since = SinceRequestSchema.safeParse(json);
    if (since.success) {
      await this.handleSinceRequest(seatPlayerId, since.data.lastSeenSeq);
      return;
    }

    const resync = ResyncRequestSchema.safeParse(json);
    if (resync.success) {
      await this.handleResyncRequest(seatPlayerId);
      return;
    }

    const versionOnly = ClientMessageVersionOnlySchema.safeParse(json);
    if (!versionOnly.success || versionOnly.data.v !== PROTOCOL_VERSION) {
      this.sendError(
        seatPlayerId,
        `unsupported protocol version (server is v${PROTOCOL_VERSION})`,
      );
      return;
    }

    const parsed = ClientMessageSchema.safeParse(json);
    if (!parsed.success) {
      this.sendError(seatPlayerId, "malformed client message");
      return;
    }
    const clientMessage = parsed.data;

    const meta = await this.getMeta();
    if (clientMessage.matchId !== meta.matchId) {
      this.sendError(seatPlayerId, "message addressed to a different match");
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

  private async handleSeatSocketGone(ws: WebSocket): Promise<void> {
    const playerId = this.seatFor(ws);
    if (!playerId) return;

    // If another socket is still registered for this seat (the eviction
    // path closes the OLD socket after the NEW one is already accepted —
    // see `handleWebSocketUpgrade`), this close doesn't represent the seat
    // actually going dark, so no disconnect grace should start.
    const remaining = this.ctx.getWebSockets(`${SEAT_TAG_PREFIX}${playerId}`);
    if (remaining.length > 0) return;

    const seats = await this.getSeats();
    const seat = seats[playerId];
    if (seat) {
      seat.connected = false;
      seats[playerId] = seat;
      await this.ctx.storage.put("seats", seats);
    }

    const state = await this.getMatchState();
    if (state.phase === "gameOver") return;

    const timers = await this.getTimers();
    timers.disconnectGraceAt[playerId] = Date.now() + DISCONNECT_GRACE_MS;
    await this.ctx.storage.put("timers", timers);
    await this.scheduleNextAlarm();
  }

  // --- Command application + broadcast --------------------------------

  private async applyClientCommand(
    playerId: PlayerId,
    clientMessage: ClientMessage,
  ): Promise<void> {
    const seats = await this.getSeats();
    const seat = seats[playerId]!;

    if (clientMessage.clientSeq <= seat.lastAppliedClientSeq) {
      // Already applied — ack without re-running `applyCommand` so a
      // retried/duplicated frame can never double-apply a command.
      await this.broadcastEvents([], {
        playerId,
        clientSeq: clientMessage.clientSeq,
      });
      return;
    }

    const state = await this.getMatchState();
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
    await this.ctx.storage.put("seats", seats);
    await this.ctx.storage.put("matchState", result.state);

    await this.broadcastEvents(result.events, {
      playerId,
      clientSeq: clientMessage.clientSeq,
    });
    await this.refreshTimersAfterStateChange(result.state);
  }

  private async appendEvents(
    events: MatchEvent[],
  ): Promise<{ fromSeq: number; toSeq: number }> {
    const start = await this.getNextServerSeq();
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
    if (events.length > 0) {
      await this.ctx.storage.put("nextServerSeq", seq);
    }
    return { fromSeq: start, toSeq: seq - 1 };
  }

  private async broadcastEvents(
    rawEvents: MatchEvent[],
    ackFor?: { playerId: PlayerId; clientSeq: number },
  ): Promise<void> {
    const { toSeq } = await this.appendEvents(rawEvents);
    const serverSeq = Math.max(0, toSeq);
    const meta = await this.getMeta();

    for (const playerId of meta.playerIds) {
      const projected = projectEvents(rawEvents, playerId);
      const msg: ServerMessage = {
        type: "events",
        v: PROTOCOL_VERSION,
        serverSeq,
        ackClientSeq:
          ackFor && ackFor.playerId === playerId ? ackFor.clientSeq : undefined,
        events: projected,
      };
      this.sendToSeat(playerId, msg);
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

  private sendRejected(
    playerId: PlayerId,
    clientSeq: number,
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

  private sendError(playerId: PlayerId, message: string): void {
    this.sendToSeat(playerId, { type: "error", v: PROTOCOL_VERSION, message });
  }

  private async handleSinceRequest(
    playerId: PlayerId,
    lastSeenSeq: number,
  ): Promise<void> {
    const cursor = this.sql.exec<{ serverSeq: number; json: string }>(
      "SELECT serverSeq, json FROM events WHERE serverSeq > ? ORDER BY serverSeq ASC",
      lastSeenSeq,
    );
    const rows = cursor.toArray();

    if (rows.length === 0) {
      const highWaterMark = Math.max(0, (await this.getNextServerSeq()) - 1);
      this.sendToSeat(playerId, {
        type: "events",
        v: PROTOCOL_VERSION,
        serverSeq: highWaterMark,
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

  private async handleResyncRequest(playerId: PlayerId): Promise<void> {
    const state = await this.getMatchState();
    const playerView = buildView(state, playerId, this.getEngineContext());
    const highWaterMark = Math.max(0, (await this.getNextServerSeq()) - 1);
    this.sendToSeat(playerId, {
      type: "resync",
      v: PROTOCOL_VERSION,
      serverSeq: highWaterMark,
      view: playerView,
    });
  }

  // --- Timers (one alarm, earliest-deadline record) --------------------

  private async refreshTimersAfterStateChange(
    state: MatchState,
  ): Promise<void> {
    const timers = await this.getTimers();
    if (state.phase === "gameOver") {
      timers.turnTimeoutAt = null;
      timers.disconnectGraceAt = {};
    } else if (state.phase === "main") {
      timers.turnTimeoutAt = Date.now() + TURN_TIMEOUT_MS;
    } else {
      // Mulligan phase: no per-turn timer yet (per the plan, the turn
      // timer is a `main`-phase concept — `EndTurn` isn't even legal
      // during mulligan).
      timers.turnTimeoutAt = null;
    }
    await this.ctx.storage.put("timers", timers);
    await this.scheduleNextAlarm();
  }

  private async scheduleNextAlarm(): Promise<void> {
    const timers = await this.getTimers();
    const deadline = nextDeadline(timers);
    if (deadline === null) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(deadline);
    }
  }

  /**
   * The one narrow exception to "the DO never re-implements rules": WHO
   * wins and WHETHER the match may legally end here is decided entirely
   * by `applyCommand`'s `Concede` branch (identical state transition to a
   * voluntary concede — same `winnerId`/`phase` derivation). `reason` is
   * not part of `MatchState` at all (see `@gom/engine`'s `types/state.ts`)
   * — it's narrative metadata the engine's `Concede` handler happens to
   * hard-code as `"concede"` regardless of WHY the command was issued.
   * Relabeling it to `"timeout"` here, for a server-synthesized auto-loss
   * the engine has no dedicated command for (the engine is deliberately
   * wall-clock-free — "the DO owns time" — so it can't know "this is the
   * third consecutive timeout" on its own), changes no game-state fact:
   * fold(commands) == state still holds because `state` never stores
   * `reason` anywhere for a replay to reproduce.
   */
  private static relabelMatchEndedReason(
    events: MatchEvent[],
    reason: "timeout",
  ): MatchEvent[] {
    return events.map((event) =>
      event.type === "MatchEnded" ? { ...event, reason } : event,
    );
  }

  async alarm(): Promise<void> {
    const timers = await this.getTimers();
    const next = earliestTimer(timers);
    if (!next) return;

    if (next.kind === "turnTimeout") {
      await this.handleTurnTimeout();
    } else if (next.kind === "disconnectGrace") {
      await this.handleDisconnectGrace(next.playerId);
    } else {
      await this.handleRoomExpiry();
    }
  }

  private async handleTurnTimeout(): Promise<void> {
    const state = await this.getMatchState();
    if (state.phase !== "main") {
      // Stale timer (e.g. the match ended by other means already) —
      // clear it and move on to whatever's next.
      const timers = await this.getTimers();
      timers.turnTimeoutAt = null;
      await this.ctx.storage.put("timers", timers);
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
      const timers = await this.getTimers();
      timers.turnTimeoutAt = null;
      await this.ctx.storage.put("timers", timers);
      await this.scheduleNextAlarm();
      return;
    }

    await this.ctx.storage.put("matchState", result.state);
    await this.broadcastEvents(result.events);

    const seats = await this.getSeats();
    const seat = seats[timedOutPlayerId]!;
    seat.consecutiveTimeouts += 1;

    let finalState = result.state;
    if (
      seat.consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS &&
      result.state.phase !== "gameOver"
    ) {
      const concede = applyCommand(
        result.state,
        { type: "Concede", playerId: timedOutPlayerId },
        engineCtx,
      );
      if (concede.ok) {
        finalState = concede.state;
        await this.ctx.storage.put("matchState", concede.state);
        await this.broadcastEvents(
          MatchRoom.relabelMatchEndedReason(concede.events, "timeout"),
        );
        seat.consecutiveTimeouts = 0;
      }
    }
    seats[timedOutPlayerId] = seat;
    await this.ctx.storage.put("seats", seats);

    await this.refreshTimersAfterStateChange(finalState);
  }

  private async handleDisconnectGrace(playerId: PlayerId): Promise<void> {
    const timers = await this.getTimers();
    delete timers.disconnectGraceAt[playerId];
    await this.ctx.storage.put("timers", timers);

    const state = await this.getMatchState();
    if (state.phase === "gameOver") {
      await this.scheduleNextAlarm();
      return;
    }

    const engineCtx = this.getEngineContext();
    const result = applyCommand(
      state,
      { type: "Concede", playerId },
      engineCtx,
    );
    let finalState = state;
    if (result.ok) {
      finalState = result.state;
      await this.ctx.storage.put("matchState", result.state);
      await this.broadcastEvents(result.events);
    }
    await this.refreshTimersAfterStateChange(finalState);
  }

  private async handleRoomExpiry(): Promise<void> {
    const timers = await this.getTimers();
    timers.roomExpiryAt = null;
    await this.ctx.storage.put("timers", timers);

    const state = await this.getMatchState();
    if (state.phase !== "gameOver") {
      const engineCtx = this.getEngineContext();
      const result = applyCommand(
        state,
        { type: "Concede", playerId: state.activePlayerId },
        engineCtx,
      );
      if (result.ok) {
        await this.ctx.storage.put("matchState", result.state);
        await this.broadcastEvents(
          MatchRoom.relabelMatchEndedReason(result.events, "timeout"),
        );
      }
    }
    await this.scheduleNextAlarm();
  }
}
