import {
  JoinLobbyRequestSchema,
  PROTOCOL_VERSION,
  ReadyRequestSchema,
  parseWsSubprotocol,
  type CreateLobbyResponse,
} from "@gom/protocol";
import { verifyTicket } from "./auth/ticket";
import type { Env } from "./env";
import { generateRoomCode } from "./lobby/roomCode";
import { TokenBucketLimiter } from "./rateLimit";

export { Lobby } from "./durable/Lobby";
export { MatchRoom } from "./durable/MatchRoom";

const ROOM_CODE_PATTERN = "[A-Z0-9]{6}";
const CREATE_LOBBY_ATTEMPTS = 5;

// Per-IP token buckets, one per path family — see `rateLimit.ts`'s own
// doc comment for the in-memory-per-isolate limitation this is subject
// to. Module-scope so they persist across requests within one isolate's
// lifetime (not across isolates/deploys — again, documented, not fixed,
// per the plan).
const lobbyLimiter = new TokenBucketLimiter({
  capacity: 20,
  refillPerSecond: 0.5,
});
const wsLimiter = new TokenBucketLimiter({ capacity: 30, refillPerSecond: 1 });

function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function passthroughJson(res: Response): Promise<Response> {
  const text = await res.text();
  return new Response(text, {
    status: res.status,
    headers: { "content-type": "application/json" },
  });
}

function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function createLobby(env: Env): Promise<Response> {
  for (let attempt = 0; attempt < CREATE_LOBBY_ATTEMPTS; attempt++) {
    const roomCode = generateRoomCode();
    const stub = env.LOBBY.get(env.LOBBY.idFromName(roomCode));
    const res = await stub.fetch(
      `http://lobby/internal/create?roomCode=${roomCode}`,
      { method: "POST" },
    );
    if (res.status === 201) {
      const body: CreateLobbyResponse = { roomCode, lobbyId: roomCode };
      return json(body, 201);
    }
    // 409 == this code is already taken; loop and try a fresh one.
  }
  return json({ error: "could not allocate a room code" }, 500);
}

async function joinLobby(
  env: Env,
  roomCode: string,
  request: Request,
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid JSON body" }, 400);
  }
  const parsed = JoinLobbyRequestSchema.safeParse(body);
  if (!parsed.success) {
    return json(
      { error: "invalid join request", issues: parsed.error.issues },
      400,
    );
  }

  const stub = env.LOBBY.get(env.LOBBY.idFromName(roomCode));
  const res = await stub.fetch("http://lobby/internal/join", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(parsed.data),
  });
  return passthroughJson(res);
}

async function readyLobby(
  env: Env,
  roomCode: string,
  request: Request,
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid JSON body" }, 400);
  }
  const parsed = ReadyRequestSchema.safeParse(body);
  if (!parsed.success) {
    return json(
      { error: "invalid ready request", issues: parsed.error.issues },
      400,
    );
  }

  const stub = env.LOBBY.get(env.LOBBY.idFromName(roomCode));
  const res = await stub.fetch("http://lobby/internal/ready", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(parsed.data),
  });
  return passthroughJson(res);
}

async function getLobbyState(
  env: Env,
  roomCode: string,
  playerId: string | null,
): Promise<Response> {
  const stub = env.LOBBY.get(env.LOBBY.idFromName(roomCode));
  const qs = playerId ? `?playerId=${encodeURIComponent(playerId)}` : "";
  const res = await stub.fetch(`http://lobby/internal/state${qs}`, {
    method: "GET",
  });
  return passthroughJson(res);
}

/**
 * Upgrades `GET /match/:matchId/ws?playerId=<id>` to a WebSocket, after
 * checking everything ONLY the Worker (not the `MatchRoom` DO) can check
 * statelessly: `Origin` allowlist, protocol version, and — for a fresh
 * `ticket` connect — the ticket's HMAC signature/expiry/match+seat match.
 * A `reconnect` connect's token is opaque here; its validity (does it
 * match the seat's currently-stored token?) can only be checked by the
 * specific `MatchRoom` instance that issued it, so that check happens
 * downstream in `MatchRoom.handleWebSocketUpgrade`.
 */
async function connectMatchWebSocket(
  env: Env,
  matchId: string,
  request: Request,
): Promise<Response> {
  const url = new URL(request.url);
  const playerId = url.searchParams.get("playerId");
  if (!playerId) return json({ error: "missing playerId query param" }, 400);

  const origin = request.headers.get("Origin");
  const allowed = allowedOrigins(env);
  if (allowed.length > 0 && origin && !allowed.includes(origin)) {
    return json({ error: "origin not allowed" }, 403);
  }

  const parsedProtocol = parseWsSubprotocol(
    request.headers.get("Sec-WebSocket-Protocol"),
  );
  if (!parsedProtocol) {
    return json({ error: "missing or malformed Sec-WebSocket-Protocol" }, 400);
  }
  if (parsedProtocol.version !== PROTOCOL_VERSION) {
    return json(
      { error: `unsupported protocol version v${parsedProtocol.version}` },
      400,
    );
  }

  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set("X-GoM-Player-Id", playerId);
  forwardedHeaders.set("X-GoM-Credential-Kind", parsedProtocol.kind);

  if (parsedProtocol.kind === "ticket") {
    const verified = await verifyTicket(
      parsedProtocol.token,
      env.TICKET_HMAC_SECRET,
    );
    if (!verified.ok) {
      return json({ error: `invalid ticket: ${verified.reason}` }, 401);
    }
    if (
      verified.payload.matchId !== matchId ||
      verified.payload.playerId !== playerId
    ) {
      return json({ error: "ticket does not match this seat/match" }, 401);
    }
    forwardedHeaders.set("X-GoM-Jti", verified.payload.jti);
  } else {
    forwardedHeaders.set("X-GoM-Reconnect-Token", parsedProtocol.token);
  }

  const stub = env.MATCH_ROOM.get(env.MATCH_ROOM.idFromName(matchId));
  const forwarded = new Request("http://match/internal/ws", {
    method: "GET",
    headers: forwardedHeaders,
  });
  return stub.fetch(forwarded);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const ip = clientIp(request);

    if (url.pathname === "/lobby" && request.method === "POST") {
      if (!lobbyLimiter.tryConsume(`create:${ip}`)) {
        return json({ error: "rate limited" }, 429);
      }
      return createLobby(env);
    }

    const joinMatch = url.pathname.match(
      new RegExp(`^/lobby/(${ROOM_CODE_PATTERN})/join$`),
    );
    if (joinMatch && request.method === "POST") {
      if (!lobbyLimiter.tryConsume(`join:${ip}`)) {
        return json({ error: "rate limited" }, 429);
      }
      return joinLobby(env, joinMatch[1]!, request);
    }

    const readyMatch = url.pathname.match(
      new RegExp(`^/lobby/(${ROOM_CODE_PATTERN})/ready$`),
    );
    if (readyMatch && request.method === "POST") {
      if (!lobbyLimiter.tryConsume(`ready:${ip}`)) {
        return json({ error: "rate limited" }, 429);
      }
      return readyLobby(env, readyMatch[1]!, request);
    }

    const getMatch = url.pathname.match(
      new RegExp(`^/lobby/(${ROOM_CODE_PATTERN})$`),
    );
    if (getMatch && request.method === "GET") {
      return getLobbyState(env, getMatch[1]!, url.searchParams.get("playerId"));
    }

    const wsMatch = url.pathname.match(/^\/match\/([^/]+)\/ws$/);
    if (wsMatch && request.method === "GET") {
      if (!wsLimiter.tryConsume(`ws:${ip}`)) {
        return json({ error: "rate limited" }, 429);
      }
      return connectMatchWebSocket(env, wsMatch[1]!, request);
    }

    return json({ error: "not found" }, 404);
  },
};
