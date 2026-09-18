import { DurableObject } from "cloudflare:workers";
import {
  validateDeckAgainstFormat,
  isStarterDefinitionId,
  type DeckFormat,
} from "@gom/content";
import type { PlayerId } from "@gom/engine";
import {
  generateJti,
  mintTicket,
  type LobbySeat,
  type LobbyStateResponse,
  type LobbyStatus,
} from "@gom/protocol";
import {
  buildContentRegistry,
  getContentSource,
  type ContentSource,
} from "../content/registry";
import type { Env } from "../env";
import type { SeedRequestBody } from "./MatchRoom";

const LOBBY_EXPIRY_MS = 10 * 60 * 1000;
const TICKET_TTL_SECONDS = 30;

/**
 * Stage 2b: online/ranked play is pinned to exactly one published
 * `contentVersion` per match (per the plan's "contentVersion pinned per
 * match" rule) — a deck may not contain a card whose design is only
 * locally visible because a wallet's own most-recent mint hasn't been
 * reviewed into a published snapshot yet. `allowPending: false` here is
 * actually `deck/format.ts`'s own default when omitted, but it's spelled
 * out explicitly so this format's intent reads the same as
 * `UNRESTRICTED_FORMAT`'s (solo practice, `allowPending: true`) does —
 * one is not simply "the other with a field missing". No banned ids and
 * no starter restriction yet (`policy: "unrestricted"`): the starter set
 * remains fully legal online until a real ranked format needs otherwise.
 */
const ONLINE_FORMAT: DeckFormat = Object.freeze({
  name: "online",
  policy: "unrestricted",
  allowPending: false,
});

/** Header the Worker (`index.ts`) sets on every internal fetch to this DO,
 * carrying the ALREADY-VERIFIED identity's player id (finding 1). Never
 * read from a request body or query string here — `index.ts` verifies the
 * caller's identity token before this DO ever sees the request, and this
 * header is the ONLY channel that verified player id travels through.
 * `Lobby` cannot itself re-verify a token (it has no access to
 * `Authorization` semantics beyond what the Worker forwards), so it trusts
 * this header the same way it already trusted `X-GoM-Player-Id` for the
 * match WebSocket path in `MatchRoom.ts` — both are internal, Worker-to-DO
 * only traffic, never reachable directly from the internet. */
const PLAYER_ID_HEADER = "X-GoM-Player-Id";

interface LobbySeatState {
  playerId: PlayerId;
  deck: string[];
  ready: boolean;
  ticket: string | null;
}

interface LobbyState {
  roomCode: string;
  status: LobbyStatus;
  /** Insertion order is seat assignment order: index 0 is "p1" (goes
   * first per the plan's "assign seats by occupancy, not by identity
   * presence" rule), index 1 is "p2". */
  seatOrder: PlayerId[];
  seats: Record<PlayerId, LobbySeatState>;
  matchId: string | null;
  createdAt: number;
}

interface JoinRequestBody {
  deck: string[];
}

/**
 * Finding #3 (MAJOR, verified live): both call sites below used to call
 * `validateDeckAgainstFormat(deck, registry, ONLINE_FORMAT)` with NO
 * fifth `options` argument — `ONLINE_FORMAT.allowPending: false` reads as
 * "pending cards are rejected online", but `deck/format.ts`'s own pending
 * check is gated on `options.pendingDefinitionIds` ALSO being supplied
 * (`if (!format.allowPending && options.pendingDefinitionIds)`), so
 * omitting it silently skipped the check entirely — the described
 * protection never actually ran, for any deck, ever. The manifest (never
 * the caller's own claim about which of ITS cards are pending) is the
 * authority: any non-starter id in the deck that isn't in the published
 * manifest is pending by definition. Starter ids are excluded even though
 * they too are absent from `manifest.designs` (they're synthetic, never
 * classified from raw token data) — they are never pending.
 */
function computePendingDefinitionIds(
  deck: readonly string[],
  source: ContentSource,
): Set<string> {
  const pending = new Set<string>();
  for (const definitionId of deck) {
    if (isStarterDefinitionId(definitionId)) continue;
    if (!source.manifest.has(definitionId)) pending.add(definitionId);
  }
  return pending;
}

function emptyLobby(roomCode: string): LobbyState {
  return {
    roomCode,
    status: "waiting",
    seatOrder: [],
    seats: {},
    matchId: null,
    createdAt: Date.now(),
  };
}

/**
 * Finding 1 / finding 15: the wire response never names either seat's real
 * player id anymore — only its assignment-order LABEL ("p1"/"p2") plus a
 * `you` marker relative to `requesterPlayerId`. A poller with no seat in
 * this lobby (shouldn't normally happen once every route requires
 * identity, but defensively handled) simply gets `you: false` on every
 * seat.
 */
function toLobbySeats(
  lobby: LobbyState,
  requesterPlayerId: string,
): LobbySeat[] {
  return lobby.seatOrder.map((playerId, index) => {
    const seat = lobby.seats[playerId]!;
    return {
      seat: index === 0 ? "p1" : "p2",
      ready: seat.ready,
      hasTicket: seat.ticket !== null,
      you: playerId === requesterPlayerId,
    };
  });
}

/**
 * One `Lobby` DO per room code (`idFromName(roomCode)`), SQLite-backed
 * (`wrangler.toml`). State machine: `waiting` (0-1 seats) -> `connected`
 * (2 seats, not both ready) -> `ready` (one seat ready) -> `started` (both
 * ready, decks validated, `MatchRoom` seeded) -> `expired` (10-minute
 * alarm fired before `started`). Reimplemented from scratch per the
 * plan's IDENTITY SEPARATION rule — this file never references, and was
 * never copied from, any other project's room-code lobby.
 *
 * Every mutating/reading route below takes its acting player id from
 * `PLAYER_ID_HEADER`, set by the Worker AFTER it verifies an identity
 * token (`src/auth/identity.ts`) — never from a request body or query
 * string (finding 1). This is what makes "join/ready/read as a seat that
 * isn't yours" structurally impossible rather than merely unvalidated.
 */
export class Lobby extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private async getState(): Promise<LobbyState | null> {
    return (await this.ctx.storage.get<LobbyState>("lobby")) ?? null;
  }

  private async putState(lobby: LobbyState): Promise<void> {
    await this.ctx.storage.put("lobby", lobby);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const playerId = request.headers.get(PLAYER_ID_HEADER);

    if (url.pathname === "/internal/create" && request.method === "POST") {
      return this.handleCreate(url.searchParams.get("roomCode") ?? "");
    }
    if (url.pathname === "/internal/join" && request.method === "POST") {
      if (!playerId) return new Response("missing player id", { status: 400 });
      return this.handleJoin(playerId, await request.json());
    }
    if (url.pathname === "/internal/ready" && request.method === "POST") {
      if (!playerId) return new Response("missing player id", { status: 400 });
      return this.handleReady(playerId);
    }
    if (url.pathname === "/internal/state" && request.method === "GET") {
      if (!playerId) return new Response("missing player id", { status: 400 });
      return this.handleGetState(playerId);
    }
    return new Response("not found", { status: 404 });
  }

  private async handleCreate(roomCode: string): Promise<Response> {
    if (!roomCode) return new Response("missing roomCode", { status: 400 });
    const existing = await this.getState();
    if (existing) {
      return new Response(JSON.stringify({ ok: false, reason: "COLLISION" }), {
        status: 409,
      });
    }
    const lobby = emptyLobby(roomCode);
    await this.putState(lobby);
    await this.ctx.storage.setAlarm(Date.now() + LOBBY_EXPIRY_MS);
    return new Response(JSON.stringify({ ok: true }), { status: 201 });
  }

  private async handleJoin(
    playerId: PlayerId,
    body: unknown,
  ): Promise<Response> {
    const { deck } = body as JoinRequestBody;
    const lobby = await this.getState();
    if (!lobby) return new Response("not found", { status: 404 });
    if (lobby.status === "expired") {
      return new Response(JSON.stringify({ ok: false, reason: "EXPIRED" }), {
        status: 410,
      });
    }

    // Finding 7: validate the deck at JOIN time too, not only at `ready` —
    // an oversized-but-schema-legal (per `JoinLobbyRequestSchema`'s own
    // `.max()` caps) or otherwise invalid deck is rejected immediately
    // instead of silently sitting in lobby state until the ready-time
    // check. Uses the exact same `validateDeckAgainstFormat` the
    // ready-time check already calls — one source of truth, checked
    // twice (early feedback at join, final gate at ready). Stage 2b:
    // pinned against the published content's own registry, format
    // `ONLINE_FORMAT` (rejects pending/unpublished designs).
    const source = getContentSource(this.env);
    const registry = buildContentRegistry(source);
    const pendingDefinitionIds = computePendingDefinitionIds(deck, source);
    const deckCheck = validateDeckAgainstFormat(
      deck,
      registry,
      ONLINE_FORMAT,
      undefined,
      { pendingDefinitionIds },
    );
    if (!deckCheck.ok) {
      return new Response(
        JSON.stringify({
          ok: false,
          reason: "INVALID_DECK",
          errors: deckCheck.errors,
        }),
        { status: 422 },
      );
    }

    if (lobby.seats[playerId]) {
      // Idempotent re-join: the same playerId may reconnect to the lobby
      // (e.g. a page refresh before the match starts) and simply refresh
      // its deck selection rather than being treated as a second seat.
      lobby.seats[playerId] = { ...lobby.seats[playerId]!, deck };
      await this.putState(lobby);
      return this.stateResponse(lobby, playerId, 200);
    }

    if (lobby.seatOrder.length >= 2) {
      return new Response(JSON.stringify({ ok: false, reason: "FULL" }), {
        status: 409,
      });
    }

    lobby.seatOrder.push(playerId);
    lobby.seats[playerId] = { playerId, deck, ready: false, ticket: null };
    lobby.status = lobby.seatOrder.length === 2 ? "connected" : "waiting";
    await this.putState(lobby);
    return this.stateResponse(lobby, playerId, 201);
  }

  private async handleReady(playerId: PlayerId): Promise<Response> {
    const lobby = await this.getState();
    if (!lobby) return new Response("not found", { status: 404 });
    const seat = lobby.seats[playerId];
    if (!seat) return new Response("not seated", { status: 404 });

    // Residual 1: a status guard, checked BEFORE this call is allowed to
    // mutate anything. Without this, a second `POST /lobby/:code/ready`
    // arriving after the match already started (a retried request, a
    // double-click, a client that never saw the first response) fell
    // straight through into the exact same "both ready -> start the
    // match" path below — both seats' `ready` flags are already `true`
    // from the first call, so `bothReady` is still `true` — minting a
    // SECOND `matchId`, seeding a SECOND `MatchRoom` for it, and
    // overwriting BOTH seats' tickets with freshly-minted ones. Anyone
    // still holding the FIRST response's ticket (e.g. the other seat,
    // which never re-requested) would then hold a ticket for a
    // `MatchRoom` this lobby had already abandoned.
    if (lobby.status === "expired") {
      return new Response(JSON.stringify({ ok: false, reason: "EXPIRED" }), {
        status: 410,
      });
    }
    if (lobby.status === "started") {
      // Idempotent: report the lobby's CURRENT state (including whichever
      // ticket this seat already has on file from the call that actually
      // started the match) instead of re-running the start path.
      return this.stateResponse(lobby, playerId, 200);
    }

    seat.ready = true;
    lobby.seats[playerId] = seat;

    const bothPresent = lobby.seatOrder.length === 2;
    const bothReady =
      bothPresent && lobby.seatOrder.every((id) => lobby.seats[id]!.ready);

    if (!bothReady) {
      lobby.status = bothPresent ? "ready" : "waiting";
      await this.putState(lobby);
      return this.stateResponse(lobby, playerId, 200);
    }

    const source = getContentSource(this.env);
    const registry = buildContentRegistry(source);
    const deckErrors: Record<PlayerId, unknown> = {};
    for (const id of lobby.seatOrder) {
      const seatDeck = lobby.seats[id]!.deck;
      const pendingDefinitionIds = computePendingDefinitionIds(
        seatDeck,
        source,
      );
      const result = validateDeckAgainstFormat(
        seatDeck,
        registry,
        ONLINE_FORMAT,
        undefined,
        { pendingDefinitionIds },
      );
      if (!result.ok) deckErrors[id] = result.errors;
    }
    if (Object.keys(deckErrors).length > 0) {
      return new Response(JSON.stringify({ ok: false, errors: deckErrors }), {
        status: 422,
      });
    }

    const matchId = crypto.randomUUID();
    const seed = crypto.randomUUID();
    const [p1, p2] = lobby.seatOrder as [PlayerId, PlayerId];

    const seedBody: SeedRequestBody = {
      matchId,
      seed,
      players: [
        { id: p1, deck: lobby.seats[p1]!.deck },
        { id: p2, deck: lobby.seats[p2]!.deck },
      ],
    };
    const matchStub = this.env.MATCH_ROOM.get(
      this.env.MATCH_ROOM.idFromName(matchId),
    );
    await matchStub.fetch("http://match/internal/seed", {
      method: "POST",
      body: JSON.stringify(seedBody),
      headers: { "content-type": "application/json" },
    });

    const now = Math.floor(Date.now() / 1000);
    for (const id of lobby.seatOrder) {
      const ticket = await mintTicket(
        {
          matchId,
          playerId: id,
          jti: generateJti(),
          // Residual 3: tickets now carry `iat` too, so `verifyTicket` can
          // apply the same max-TTL discipline identity tokens get — see
          // `auth/ticket.ts`'s doc comment.
          iat: now,
          exp: now + TICKET_TTL_SECONDS,
          aud: "gom-match",
        },
        this.env.TICKET_HMAC_SECRET,
      );
      lobby.seats[id]!.ticket = ticket;
    }

    lobby.status = "started";
    lobby.matchId = matchId;
    await this.putState(lobby);

    return this.stateResponse(lobby, playerId, 200);
  }

  private async handleGetState(playerId: PlayerId): Promise<Response> {
    const lobby = await this.getState();
    if (!lobby) return new Response("not found", { status: 404 });
    return this.stateResponse(lobby, playerId, 200);
  }

  private stateResponse(
    lobby: LobbyState,
    requesterPlayerId: PlayerId,
    status: number,
  ): Response {
    const body: LobbyStateResponse = {
      roomCode: lobby.roomCode,
      status: lobby.status,
      seats: toLobbySeats(lobby, requesterPlayerId),
      matchId: lobby.matchId ?? undefined,
      ticket: lobby.seats[requesterPlayerId]?.ticket ?? undefined,
    };
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  async alarm(): Promise<void> {
    const lobby = await this.getState();
    if (!lobby) return;
    if (lobby.status !== "started") {
      lobby.status = "expired";
      await this.putState(lobby);
    }
  }
}
