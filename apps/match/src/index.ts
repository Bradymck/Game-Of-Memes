import {
  JoinLobbyRequestSchema,
  PROTOCOL_VERSION,
  ReadyRequestSchema,
  parseWsSubprotocol,
  type CreateLobbyResponse,
} from "@gom/protocol";
import { verifyIdentity, verifyIdentityFromRequest } from "./auth/identity";
import { verifyTicket } from "./auth/ticket";
import type { Env } from "./env";
import { generateRoomCode } from "./lobby/roomCode";

export { Lobby } from "./durable/Lobby";
export { MatchRoom } from "./durable/MatchRoom";
export { RateLimiter } from "./durable/RateLimiter";

const ROOM_CODE_PATTERN = "[A-Z0-9]{6}";
const CREATE_LOBBY_ATTEMPTS = 5;

/**
 * Finding 9: rate-limit budgets, now enforced by the authoritative
 * `RateLimiter` Durable Object (`durable/RateLimiter.ts`) instead of a
 * per-Worker-isolate in-memory bucket. Capacities/refill rates for
 * create/join/ready/ws are UNCHANGED from the old in-memory limiter (not
 * retuned — same numbers, different (correct) enforcement point);
 * `lobbyGet` is new — `GET /lobby/:code` previously had no limit at all.
 */
const RATE_LIMITS = {
  lobbyCreate: { capacity: 20, refillPerSecond: 0.5 },
  lobbyJoin: { capacity: 20, refillPerSecond: 0.5 },
  lobbyReady: { capacity: 20, refillPerSecond: 0.5 },
  lobbyGet: { capacity: 30, refillPerSecond: 1 },
  ws: { capacity: 30, refillPerSecond: 1 },
} as const;

type RateLimitBudget = { capacity: number; refillPerSecond: number };

/** Residual 4: a caller with no `CF-Connecting-IP` header used to fall
 * back to the literal string `"unknown"`, keyed at the SAME (comparatively
 * generous) capacity as every real-IP caller on that route — every
 * no-IP caller on a given route shared one bucket at full route capacity,
 * so a flood of no-IP requests could still exhaust it (and, since nothing
 * else distinguished them, starve every OTHER no-IP caller on that same
 * route). This is a dedicated, much stricter budget instead — the
 * inability to present an IP should buy a caller LESS trust, never the
 * same amount as a distinguishable one. */
const NO_IP_RATE_LIMIT: RateLimitBudget = {
  capacity: 5,
  refillPerSecond: 0.05,
};

function clientIp(request: Request): string | null {
  return request.headers.get("CF-Connecting-IP");
}

/** Builds the `{key, budget}` pair for the pre-identity, per-IP rate-limit
 * gate on `routeLabel` (residual 4). A present IP gets its own key at the
 * route's normal budget; a missing one collapses onto a single
 * `<routeLabel>:no-ip` key at `NO_IP_RATE_LIMIT` instead of a shared
 * "unknown" bucket running at full capacity. */
function ipRateLimitTarget(
  routeLabel: string,
  ip: string | null,
  budget: RateLimitBudget,
): { key: string; budget: RateLimitBudget } {
  if (ip === null) {
    return { key: `${routeLabel}:no-ip`, budget: NO_IP_RATE_LIMIT };
  }
  return { key: `${routeLabel}:${ip}`, budget };
}

/**
 * Calls the authoritative `RateLimiter` Durable Object for `key` (finding
 * 9). One DO instance per distinct key (`idFromName(key)`), so the limit
 * is enforced globally for that key regardless of which Worker
 * isolate/colo handled the request.
 */
async function checkRateLimit(
  env: Env,
  key: string,
  budget: { capacity: number; refillPerSecond: number },
): Promise<boolean> {
  const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(key));
  const res = await stub.fetch(
    `http://rate-limiter/consume?capacity=${budget.capacity}&refillPerSecond=${budget.refillPerSecond}`,
    { method: "POST" },
  );
  const body = (await res.json()) as { allowed: boolean };
  return body.allowed;
}

function json(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...extraHeaders },
  });
}

async function passthroughJson(
  res: Response,
  extraHeaders: Record<string, string>,
): Promise<Response> {
  const text = await res.text();
  return new Response(text, {
    status: res.status,
    headers: { "content-type": "application/json", ...extraHeaders },
  });
}

function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Finding 2: CORS headers for every `/lobby*` HTTP response (including
 * preflight). Only ever echoes an Origin that's actually on the allowlist
 * — an unrecognized or missing Origin gets NO `Access-Control-Allow-
 * Origin` header at all, which is what makes a disallowed origin's
 * request unreadable by the browser even if the Worker itself returned a
 * 200. When `ALLOWED_ORIGINS` isn't configured at all, no CORS headers
 * are added (secure-by-default: nothing is cross-origin-readable until an
 * allowlist is explicitly set).
 */
function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin");
  const allowed = allowedOrigins(env);
  if (!origin || allowed.length === 0 || !allowed.includes(origin)) return {};
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
}

function optionsResponse(request: Request, env: Env): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(request, env),
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Max-Age": "86400",
    },
  });
}

type OriginCheckResult =
  { ok: true } | { ok: false; status: number; error: string };

/**
 * Finding 11: when `ALLOWED_ORIGINS` is configured, an Origin header is
 * now REQUIRED (not merely checked-if-present) on both the lobby HTTP
 * routes and the WS upgrade — the previous check only rejected a
 * PRESENT-but-disallowed Origin, silently accepting a request with no
 * Origin header at all, which any non-browser HTTP client can trivially
 * omit. `ALLOW_NO_ORIGIN=true` (`env.ts`) opts back into the old
 * behavior for local dev tooling that legitimately sends no Origin.
 */
function checkOrigin(request: Request, env: Env): OriginCheckResult {
  const allowed = allowedOrigins(env);
  if (allowed.length === 0) return { ok: true };
  const origin = request.headers.get("Origin");
  if (!origin) {
    if (env.ALLOW_NO_ORIGIN === "true") return { ok: true };
    return { ok: false, status: 403, error: "missing Origin header" };
  }
  if (!allowed.includes(origin)) {
    return { ok: false, status: 403, error: "origin not allowed" };
  }
  return { ok: true };
}

async function createLobby(
  env: Env,
  extraHeaders: Record<string, string>,
): Promise<Response> {
  for (let attempt = 0; attempt < CREATE_LOBBY_ATTEMPTS; attempt++) {
    const roomCode = generateRoomCode();
    const stub = env.LOBBY.get(env.LOBBY.idFromName(roomCode));
    const res = await stub.fetch(
      `http://lobby/internal/create?roomCode=${roomCode}`,
      { method: "POST" },
    );
    if (res.status === 201) {
      const body: CreateLobbyResponse = { roomCode, lobbyId: roomCode };
      return json(body, 201, extraHeaders);
    }
    // 409 == this code is already taken; loop and try a fresh one.
  }
  return json({ error: "could not allocate a room code" }, 500, extraHeaders);
}

/**
 * Finding 1: `playerId` comes ONLY from `verifiedPlayerId` (the caller's
 * verified identity, checked by the top-level router before this ever
 * runs) — never from the request body. `JoinLobbyRequestSchema` no longer
 * even has a `playerId` field, so a body that still carries one fails
 * `.strict()` parsing outright (a stale/malicious client finds out
 * immediately rather than being silently ignored).
 */
async function joinLobby(
  env: Env,
  roomCode: string,
  request: Request,
  verifiedPlayerId: string,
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
    headers: {
      "content-type": "application/json",
      "X-GoM-Player-Id": verifiedPlayerId,
    },
    body: JSON.stringify(parsed.data),
  });
  return passthroughJson(res, corsHeaders(request, env));
}

/** Finding 1: same reasoning as `joinLobby` — `ReadyRequestSchema` has no
 * fields at all; which seat readies is entirely the verified identity. */
async function readyLobby(
  env: Env,
  roomCode: string,
  request: Request,
  verifiedPlayerId: string,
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
    headers: {
      "content-type": "application/json",
      "X-GoM-Player-Id": verifiedPlayerId,
    },
    body: JSON.stringify(parsed.data),
  });
  return passthroughJson(res, corsHeaders(request, env));
}

/**
 * Finding 1: `?playerId=` is no longer read from the query string at all
 * — the caller's own state (seats, `you` markers, its own ticket) is
 * entirely determined by `verifiedPlayerId`. If the caller's URL still
 * carries a `playerId` query param that DISAGREES with its own verified
 * identity, that's rejected outright (400) rather than silently ignored,
 * so an integration relying on the old query param finds out immediately
 * instead of quietly reading someone else's (now-impossible) response.
 */
async function getLobbyState(
  env: Env,
  roomCode: string,
  request: Request,
  verifiedPlayerId: string,
): Promise<Response> {
  const url = new URL(request.url);
  const queryPlayerId = url.searchParams.get("playerId");
  if (queryPlayerId !== null && queryPlayerId !== verifiedPlayerId) {
    return json(
      {
        error:
          "playerId query parameter is no longer accepted; the identity token determines the caller's seat",
      },
      400,
    );
  }

  const stub = env.LOBBY.get(env.LOBBY.idFromName(roomCode));
  const res = await stub.fetch("http://lobby/internal/state", {
    method: "GET",
    headers: { "X-GoM-Player-Id": verifiedPlayerId },
  });
  return passthroughJson(res, corsHeaders(request, env));
}

/**
 * Upgrades `GET /match/:matchId/ws` to a WebSocket, after checking
 * everything ONLY the Worker (not the `MatchRoom` DO) can check
 * statelessly: `Origin` (finding 11), protocol version, the IDENTITY
 * token (finding 1 — required for both a fresh connect and a reconnect;
 * its `sub` REPLACES the old `?playerId=` query param entirely, which no
 * longer exists on this route), and — for a fresh connect only — the
 * ticket's HMAC signature/expiry/match-and-seat match. A reconnect
 * carries no ticket at all (finding 3): the identity token alone
 * authenticates it, and whether this specific seat has ever connected
 * before (so there's something to "reconnect" to) is a stateful check
 * only `MatchRoom` itself can make — see that file's
 * `handleWebSocketUpgrade`.
 */
async function connectMatchWebSocket(
  env: Env,
  matchId: string,
  request: Request,
): Promise<Response> {
  const originCheck = checkOrigin(request, env);
  if (!originCheck.ok) {
    return json({ error: originCheck.error }, originCheck.status);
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

  const identity = await verifyIdentity(
    parsedProtocol.identityToken,
    env.IDENTITY_HMAC_SECRET,
  );
  if (!identity.ok) {
    return json({ error: `invalid identity: ${identity.reason}` }, 401);
  }
  const playerId = identity.payload.sub;

  // Residual 4: a SECOND rate-limit gate, keyed by the now-verified
  // identity rather than the caller's IP — the `fetch` handler below
  // already ran the pre-identity, per-IP (or no-ip) gate before this
  // function was even called. Two distinct callers sharing an IP (NAT,
  // VPN, a mobile carrier, or simply both falling into the shared no-ip
  // bucket) can no longer starve each other's budget once they're each
  // identifiable.
  if (!(await checkRateLimit(env, `ws:sub:${playerId}`, RATE_LIMITS.ws))) {
    return json({ error: "rate limited" }, 429);
  }

  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set("X-GoM-Player-Id", playerId);

  if (parsedProtocol.ticketToken) {
    const verified = await verifyTicket(
      parsedProtocol.ticketToken,
      env.TICKET_HMAC_SECRET,
    );
    if (!verified.ok) {
      return json({ error: `invalid ticket: ${verified.reason}` }, 401);
    }
    if (
      verified.payload.matchId !== matchId ||
      verified.payload.playerId !== playerId
    ) {
      return json({ error: "ticket does not match this identity/match" }, 401);
    }
    forwardedHeaders.set("X-GoM-Credential-Kind", "ticket");
    forwardedHeaders.set("X-GoM-Jti", verified.payload.jti);
  } else {
    forwardedHeaders.set("X-GoM-Credential-Kind", "reconnect");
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
    const isLobbyPath =
      url.pathname === "/lobby" || url.pathname.startsWith("/lobby/");

    // Finding 2: CORS preflight for every /lobby* route.
    if (isLobbyPath && request.method === "OPTIONS") {
      return optionsResponse(request, env);
    }

    // Finding 11: Origin is required (once ALLOWED_ORIGINS is configured)
    // on every /lobby* route, same as the WS upgrade.
    if (isLobbyPath) {
      const originCheck = checkOrigin(request, env);
      if (!originCheck.ok) {
        return json(
          { error: originCheck.error },
          originCheck.status,
          corsHeaders(request, env),
        );
      }
    }

    if (url.pathname === "/lobby" && request.method === "POST") {
      // Residual 4: the per-IP (or no-ip) gate runs BEFORE identity is
      // verified on every route, including this one — an unauthenticated
      // flood is metered before the Worker does any verification work at
      // all, not after.
      const ipTarget = ipRateLimitTarget(
        "lobby-create",
        ip,
        RATE_LIMITS.lobbyCreate,
      );
      if (!(await checkRateLimit(env, ipTarget.key, ipTarget.budget))) {
        return json({ error: "rate limited" }, 429, corsHeaders(request, env));
      }
      // Finding 1: POST /lobby (room creation) requires a verified
      // identity too — an authenticated-caller-only gate, even though
      // room creation itself isn't seat-specific.
      const identity = await verifyIdentityFromRequest(
        request,
        env.IDENTITY_HMAC_SECRET,
      );
      if (!identity.ok) {
        return json(
          { error: identity.error },
          identity.status,
          corsHeaders(request, env),
        );
      }
      // Residual 4: a second, per-IDENTITY bucket AFTER verification — see
      // `connectMatchWebSocket`'s matching comment for why.
      if (
        !(await checkRateLimit(
          env,
          `lobby-create:sub:${identity.playerId}`,
          RATE_LIMITS.lobbyCreate,
        ))
      ) {
        return json({ error: "rate limited" }, 429, corsHeaders(request, env));
      }
      return createLobby(env, corsHeaders(request, env));
    }

    const joinMatch = url.pathname.match(
      new RegExp(`^/lobby/(${ROOM_CODE_PATTERN})/join$`),
    );
    if (joinMatch && request.method === "POST") {
      const ipTarget = ipRateLimitTarget(
        "lobby-join",
        ip,
        RATE_LIMITS.lobbyJoin,
      );
      if (!(await checkRateLimit(env, ipTarget.key, ipTarget.budget))) {
        return json({ error: "rate limited" }, 429, corsHeaders(request, env));
      }
      const identity = await verifyIdentityFromRequest(
        request,
        env.IDENTITY_HMAC_SECRET,
      );
      if (!identity.ok) {
        return json(
          { error: identity.error },
          identity.status,
          corsHeaders(request, env),
        );
      }
      if (
        !(await checkRateLimit(
          env,
          `lobby-join:sub:${identity.playerId}`,
          RATE_LIMITS.lobbyJoin,
        ))
      ) {
        return json({ error: "rate limited" }, 429, corsHeaders(request, env));
      }
      return joinLobby(env, joinMatch[1]!, request, identity.playerId);
    }

    const readyMatch = url.pathname.match(
      new RegExp(`^/lobby/(${ROOM_CODE_PATTERN})/ready$`),
    );
    if (readyMatch && request.method === "POST") {
      const ipTarget = ipRateLimitTarget(
        "lobby-ready",
        ip,
        RATE_LIMITS.lobbyReady,
      );
      if (!(await checkRateLimit(env, ipTarget.key, ipTarget.budget))) {
        return json({ error: "rate limited" }, 429, corsHeaders(request, env));
      }
      const identity = await verifyIdentityFromRequest(
        request,
        env.IDENTITY_HMAC_SECRET,
      );
      if (!identity.ok) {
        return json(
          { error: identity.error },
          identity.status,
          corsHeaders(request, env),
        );
      }
      if (
        !(await checkRateLimit(
          env,
          `lobby-ready:sub:${identity.playerId}`,
          RATE_LIMITS.lobbyReady,
        ))
      ) {
        return json({ error: "rate limited" }, 429, corsHeaders(request, env));
      }
      return readyLobby(env, readyMatch[1]!, request, identity.playerId);
    }

    const getMatch = url.pathname.match(
      new RegExp(`^/lobby/(${ROOM_CODE_PATTERN})$`),
    );
    if (getMatch && request.method === "GET") {
      // Finding 9: GET /lobby/:code previously had NO rate limit at all.
      const ipTarget = ipRateLimitTarget("lobby-get", ip, RATE_LIMITS.lobbyGet);
      if (!(await checkRateLimit(env, ipTarget.key, ipTarget.budget))) {
        return json({ error: "rate limited" }, 429, corsHeaders(request, env));
      }
      const identity = await verifyIdentityFromRequest(
        request,
        env.IDENTITY_HMAC_SECRET,
      );
      if (!identity.ok) {
        return json(
          { error: identity.error },
          identity.status,
          corsHeaders(request, env),
        );
      }
      if (
        !(await checkRateLimit(
          env,
          `lobby-get:sub:${identity.playerId}`,
          RATE_LIMITS.lobbyGet,
        ))
      ) {
        return json({ error: "rate limited" }, 429, corsHeaders(request, env));
      }
      return getLobbyState(env, getMatch[1]!, request, identity.playerId);
    }

    const wsMatch = url.pathname.match(/^\/match\/([^/]+)\/ws$/);
    if (wsMatch && request.method === "GET") {
      // Residual 4: pre-identity per-IP (or no-ip) gate on the upgrade
      // too; `connectMatchWebSocket` adds the post-identity per-sub gate
      // once it has verified who's connecting.
      const ipTarget = ipRateLimitTarget("ws", ip, RATE_LIMITS.ws);
      if (!(await checkRateLimit(env, ipTarget.key, ipTarget.budget))) {
        return json({ error: "rate limited" }, 429);
      }
      return connectMatchWebSocket(env, wsMatch[1]!, request);
    }

    return json({ error: "not found" }, 404);
  },
};
