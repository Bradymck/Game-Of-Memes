/**
 * Typed client for `@gom/match`'s lobby HTTP routes (see `apps/match/
 * README.md`'s "Wire API" table). Every route requires the caller's
 * identity token (`POST /api/lobby/identity`'s `token` — see that route's
 * doc comment) as `Authorization: Bearer <token>`; none of them accept a
 * `playerId` in a body/query anymore, so every function here takes the
 * identity token explicitly rather than assuming whoever calls `joinLobby`/
 * `readyLobby`/`getLobby` is the same caller who happened to call
 * `createLobby` in this session (the seat joining a room code someone
 * else created never called `createLobby` at all).
 *
 * Every response is parsed with `@gom/protocol`'s real zod schemas
 * (`.parse()`, not a hand-rolled type assertion) so a shape drift between
 * this client and the Worker fails loudly here instead of silently
 * misrendering. A non-2xx response is never parsed as a success shape —
 * it's surfaced as a typed `LobbyApiError` instead (see below).
 */
import {
  CreateLobbyResponseSchema,
  LobbyStateResponseSchema,
  ReadyResponseSchema,
  type CreateLobbyResponse,
  type DeckEntry,
  type LobbyStateResponse,
  type ReadyResponse,
} from "@gom/protocol";
import { getMatchServerHttpUrl } from "./matchServerConfig";

/** Every HTTP status `apps/match`'s lobby routes actually return for a
 * non-success case (see `apps/match/src/index.ts` and `durable/Lobby.ts`)
 * — 401 (missing/invalid identity), 404 (unknown room code/lobby), 409
 * (seat conflict, e.g. already occupied), 410 (lobby expired), 422
 * (invalid deck), 429 (rate limited). Kept as a named union so a caller
 * can exhaustively `switch` on `error.status` instead of guessing which
 * codes are possible. */
export type LobbyApiErrorStatus = 401 | 404 | 409 | 410 | 422 | 429;

export class LobbyApiError extends Error {
  readonly status: number;
  /** The parsed JSON error body, when the response had one and it parsed
   * — e.g. `{error: "..."}`. `undefined` for a non-JSON or empty body. */
  readonly body: unknown;

  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = "LobbyApiError";
    this.status = status;
    this.body = body;
  }
}

function extractErrorMessage(status: number, body: unknown): string {
  if (
    body &&
    typeof body === "object" &&
    "error" in body &&
    typeof (body as { error: unknown }).error === "string"
  ) {
    return (body as { error: string }).error;
  }
  return `lobby request failed with status ${status}`;
}

async function lobbyFetch(
  identityToken: string,
  path: string,
  init: { method: "GET" | "POST"; body?: unknown } = { method: "GET" },
): Promise<Response> {
  const headers = new Headers({ Authorization: `Bearer ${identityToken}` });
  let body: string | undefined;
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.body);
  }
  return fetch(`${getMatchServerHttpUrl()}${path}`, {
    method: init.method,
    headers,
    body,
  });
}

async function parseJsonBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function parseOrThrow<T>(
  response: Response,
  schema: { parse(value: unknown): T },
): Promise<T> {
  const json = await parseJsonBody(response);
  if (!response.ok) {
    throw new LobbyApiError(
      response.status,
      extractErrorMessage(response.status, json),
      json,
    );
  }
  return schema.parse(json);
}

/** `POST /lobby` — creates a fresh room code. The caller becomes seat
 * `p1` implicitly (assignment-order, per `LobbySeatSchema`'s doc comment
 * in `@gom/protocol`) once it later `joinLobby`s its own room code. */
export async function createLobby(
  identityToken: string,
): Promise<CreateLobbyResponse> {
  const response = await lobbyFetch(identityToken, "/lobby", {
    method: "POST",
  });
  return parseOrThrow(response, CreateLobbyResponseSchema);
}

/** `POST /lobby/:code/join` — occupies the next open seat with `deck`
 * (definition ids, validated server-side by the real `validateDeck`; a
 * PENDING id must instead be a `PendingDeckEntry` object carrying the
 * owned NFT's `{contractAddress, tokenId}`, independently re-verified
 * server-side by `resolvePending.ts` — see `@gom/protocol`'s
 * `PendingDeckEntrySchema` doc comment). */
export async function joinLobby(
  identityToken: string,
  roomCode: string,
  deck: DeckEntry[],
): Promise<LobbyStateResponse> {
  const response = await lobbyFetch(identityToken, `/lobby/${roomCode}/join`, {
    method: "POST",
    body: { deck },
  });
  return parseOrThrow(response, LobbyStateResponseSchema);
}

/** `POST /lobby/:code/ready` — marks the caller's own seat ready. The
 * response carries a match ticket (`ReadyResponse.ticket`) once this call
 * happens to be the one that completes the pair; the OTHER seat gets its
 * ticket from its own next `getLobby` poll instead (see
 * `LobbyStateResponse.ticket`'s doc comment in `@gom/protocol`). */
export async function readyLobby(
  identityToken: string,
  roomCode: string,
): Promise<ReadyResponse> {
  const response = await lobbyFetch(identityToken, `/lobby/${roomCode}/ready`, {
    method: "POST",
    body: {},
  });
  return parseOrThrow(response, ReadyResponseSchema);
}

/** `GET /lobby/:code` — polls the room's current state; carries the
 * caller's own not-yet-consumed ticket once available (see
 * `LobbyStateResponse.ticket`'s doc comment). */
export async function getLobby(
  identityToken: string,
  roomCode: string,
): Promise<LobbyStateResponse> {
  const response = await lobbyFetch(identityToken, `/lobby/${roomCode}`, {
    method: "GET",
  });
  return parseOrThrow(response, LobbyStateResponseSchema);
}
