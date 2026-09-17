import { DurableObject } from "cloudflare:workers";
import { validateDeck } from "@gom/content";
import type { PlayerId } from "@gom/engine";
import {
  type LobbySeat,
  type LobbyStateResponse,
  type LobbyStatus,
} from "@gom/protocol";
import { generateJti, mintTicket } from "../auth/ticket";
import { buildContentRegistry, getContentSource } from "../content/registry";
import type { Env } from "../env";
import type { SeedRequestBody } from "./MatchRoom";

const LOBBY_EXPIRY_MS = 10 * 60 * 1000;
const TICKET_TTL_SECONDS = 30;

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
  playerId: string;
  deck: string[];
}

interface ReadyRequestBody {
  playerId: string;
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

function toLobbySeats(lobby: LobbyState): LobbySeat[] {
  return lobby.seatOrder.map((playerId) => {
    const seat = lobby.seats[playerId]!;
    return { playerId, ready: seat.ready, hasTicket: seat.ticket !== null };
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

    if (url.pathname === "/internal/create" && request.method === "POST") {
      return this.handleCreate(url.searchParams.get("roomCode") ?? "");
    }
    if (url.pathname === "/internal/join" && request.method === "POST") {
      return this.handleJoin(await request.json());
    }
    if (url.pathname === "/internal/ready" && request.method === "POST") {
      return this.handleReady(await request.json());
    }
    if (url.pathname === "/internal/state" && request.method === "GET") {
      return this.handleGetState(url.searchParams.get("playerId"));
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

  private async handleJoin(body: unknown): Promise<Response> {
    const { playerId, deck } = body as JoinRequestBody;
    const lobby = await this.getState();
    if (!lobby) return new Response("not found", { status: 404 });
    if (lobby.status === "expired") {
      return new Response(JSON.stringify({ ok: false, reason: "EXPIRED" }), {
        status: 410,
      });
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

  private async handleReady(body: unknown): Promise<Response> {
    const { playerId } = body as ReadyRequestBody;
    const lobby = await this.getState();
    if (!lobby) return new Response("not found", { status: 404 });
    const seat = lobby.seats[playerId];
    if (!seat) return new Response("not seated", { status: 404 });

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
      const result = validateDeck(lobby.seats[id]!.deck, registry);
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
          exp: now + TICKET_TTL_SECONDS,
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

  private async handleGetState(playerId: string | null): Promise<Response> {
    const lobby = await this.getState();
    if (!lobby) return new Response("not found", { status: 404 });
    return this.stateResponse(lobby, playerId, 200);
  }

  private stateResponse(
    lobby: LobbyState,
    forPlayerId: string | null,
    status: number,
  ): Response {
    const body: LobbyStateResponse = {
      roomCode: lobby.roomCode,
      status: lobby.status,
      seats: toLobbySeats(lobby),
      matchId: lobby.matchId ?? undefined,
      ticket:
        forPlayerId && lobby.seats[forPlayerId]?.ticket
          ? lobby.seats[forPlayerId]!.ticket!
          : undefined,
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
