import {
  base64UrlDecode,
  type LobbySeat,
  type LobbyStateResponse,
} from "@gom/protocol";
import { IdentityMintError } from "./identityClient";
import { LobbyApiError, type LobbyApiErrorStatus } from "./lobbyApi";

/**
 * Pure helpers `app/play/online/page.tsx` derives its UI from, extracted
 * from the page itself so they're testable without rendering (same
 * pattern this repo already uses for `lib/targeting.ts` and
 * `lib/identity/handleIdentityRequest.ts` — a Next.js page component
 * can't easily be unit-rendered here, per this stage's Privy constraints,
 * so the DECISIONS live in a plain module and the page is a thin
 * consumer). Nothing here calls `fetch` or reads `Date.now()` — every
 * function takes exactly the `LobbyStateResponse` (or error) it decides
 * from.
 */

/** This caller's own seat, or `undefined` if the poll answered before the
 * caller itself had joined (shouldn't normally happen once the page always
 * joins before polling, but a defensive read rather than a non-null
 * assertion). */
export function mySeat(state: LobbyStateResponse): LobbySeat | undefined {
  return state.seats.find((seat) => seat.you);
}

/** The other seat, or `undefined` before a second player has joined. */
export function opponentSeat(state: LobbyStateResponse): LobbySeat | undefined {
  return state.seats.find((seat) => !seat.you);
}

export type LobbyPhase =
  /** Fewer than two seats occupied yet. */
  | "waiting-for-opponent"
  /** Both seats occupied, neither (or only the other seat) is ready. */
  | "connected-not-ready"
  /** This seat is ready; the other seat isn't yet. */
  | "ready-waiting-for-opponent"
  /** Both seats ready — `Lobby.ts` is about to (or just did) seed the
   * match; `status` itself may still read `"ready"` for one more poll
   * before flipping to `"started"`. */
  | "both-ready"
  /** `status === "started"` — `state.matchId` and (for the seat whose
   * poll/ready call first observed this) `state.ticket` are populated. */
  | "started";

/**
 * Classifies `state` into exactly one `LobbyPhase` the page's lobby screen
 * renders around (which copy, whether Ready is enabled, when to stop
 * polling and connect `useOnlineMatch`) — the only place this repo decides
 * "what does this lobby snapshot mean for the UI right now".
 */
export function classifyLobbyPhase(state: LobbyStateResponse): LobbyPhase {
  if (state.status === "started") return "started";
  if (state.seats.length < 2) return "waiting-for-opponent";
  const allReady = state.seats.every((seat) => seat.ready);
  if (allReady) return "both-ready";
  const me = mySeat(state);
  if (me?.ready) return "ready-waiting-for-opponent";
  return "connected-not-ready";
}

/** Whether the lobby is done polling and ready to hand off to
 * `useOnlineMatch` — requires BOTH `status === "started"` AND this
 * specific caller's own ticket (a poll answered right after the OTHER
 * seat's `ready` call completes the pair can, for one instant, report
 * `status: "started"` before this seat's own next poll has picked up its
 * ticket — see `@gom/protocol`'s `LobbyStateResponse.ticket` doc comment). */
export function isReadyToConnect(
  state: LobbyStateResponse,
): state is LobbyStateResponse & { matchId: string; ticket: string } {
  return (
    state.status === "started" &&
    typeof state.matchId === "string" &&
    typeof state.ticket === "string"
  );
}

export type LobbyUpdateDecision =
  | { kind: "connect"; matchId: string; ticket: string }
  | { kind: "show-lobby" }
  | { kind: "error"; message: string };

/**
 * Finding 14: the exact decision `app/play/online/page.tsx`'s
 * `applyLobby` makes from a fresh poll/join response PLUS whether an
 * identity token is CURRENTLY available — pulled out as its own pure
 * function (same reasoning as every other decision in this file) so the
 * "ready to connect but no identity" branch is directly unit-testable.
 * That branch is structurally unreachable through the page's own normal
 * call sites today (`identityRef.current` is always set before
 * `applyLobby` is ever invoked), but before this fix, reaching it anyway
 * (e.g. a future refactor) silently left the page frozen on whatever
 * state it last had — no error, no retry, nothing. Treated here as an
 * honest, recoverable error instead of a silent no-op.
 */
export function decideLobbyUpdate(
  lobby: LobbyStateResponse,
  hasIdentityToken: boolean,
): LobbyUpdateDecision {
  if (isReadyToConnect(lobby)) {
    if (!hasIdentityToken) {
      return {
        kind: "error",
        message:
          "Lost your session while the match was starting. Reload and try again.",
      };
    }
    return { kind: "connect", matchId: lobby.matchId, ticket: lobby.ticket };
  }
  return { kind: "show-lobby" };
}

/** Residual 3 (ops): `apps/match`'s typed lobby rejections (join/ready
 * failures like `VENDOR_BUDGET_EXCEEDED`, `PENDING_CARD`,
 * `TOKEN_NOT_OWNED`, `NO_METADATA_CARD`, `VENDOR_FETCH_FAILED`, ...) all
 * shape their JSON body as `{ok: false, reason: "<CODE>", ...}` (see
 * `apps/match/src/durable/Lobby.ts`'s various `Response` bodies) — a
 * DIFFERENT shape from the plain per-IP/per-identity rate limiter's
 * `{error: "rate limited"}`. Extracts that `reason` when present, so
 * `lobbyErrorMessage` can surface the actual code alongside its honest
 * copy instead of a single generic bucket message for every 429/422. */
function extractReasonCode(body: unknown): string | null {
  if (
    body &&
    typeof body === "object" &&
    "reason" in body &&
    typeof (body as { reason: unknown }).reason === "string"
  ) {
    return (body as { reason: string }).reason;
  }
  return null;
}

/**
 * Honest, non-technical copy for every error `apps/match`'s lobby routes
 * actually return (see `lib/lobbyApi.ts`'s `LobbyApiErrorStatus`) — never a
 * raw server error string (per this stage's "no UI copy claiming a
 * capability the code lacks" rule, applied in the other direction: no UI
 * copy pretending a real failure didn't happen, either).
 *
 * Residual 3 (ops): before this fix, EVERY 429 (a per-IP/per-identity
 * rate limit AND a real `VENDOR_BUDGET_EXCEEDED` pending-card-
 * verification rejection alike) rendered the exact same generic "Too
 * many attempts" copy — a player whose deck was rejected because the
 * server's card-verification budget was exhausted had no way to tell
 * that apart from an ordinary click-too-fast throttle, and no visible
 * code to report. `error.body.reason` (a fixed, non-sensitive enum
 * value — never raw error text) is now appended whenever the server sent
 * one, so a rejection is never silently indistinguishable from "nothing
 * happened".
 */
export function lobbyErrorMessage(error: LobbyApiError): string {
  const base = ((): string => {
    switch (error.status as LobbyApiErrorStatus | number) {
      case 401:
        return "Your session expired. Reload and try again.";
      case 404:
        return "Room not found. Check the code and try again.";
      case 409:
        return "That room is already full.";
      case 410:
        return "This room has expired. Create a new one.";
      case 422:
        return "That deck was rejected by the server.";
      case 429:
        return "Too many attempts. Wait a moment and try again.";
      default:
        return "Something went wrong reaching that room.";
    }
  })();
  const reason = extractReasonCode(error.body);
  return reason ? `${base} (code: ${reason})` : base;
}

/**
 * Honest copy for `POST /api/lobby/identity` failures (`lib/
 * identityClient.ts`'s `IdentityMintError`) — a SEPARATE error class from
 * `LobbyApiError` because it comes from a different route
 * (`app/api/lobby/identity/route.ts`, not `@gom/match`'s `/lobby*`), but
 * from the player's point of view it's the same kind of failure (a
 * server-refused request, not a dropped connection), so it gets the same
 * treatment: real per-status copy, never a raw error string. That route
 * (`lib/identity/handleIdentityRequest.ts`) returns 401 (unauthenticated),
 * 429 (rate limited), or — residual 4 (LOW, fixed) — 503
 * `IDENTITY_LOOKUP_FAILED` when a verified Privy token's wallet lookup
 * failed transiently; every other status falls to the same honest
 * fallback `lobbyErrorMessage` uses. */
export function identityMintErrorMessage(error: IdentityMintError): string {
  switch (error.status) {
    case 401:
      return "Your session expired. Reload and try again.";
    case 429:
      return "Too many attempts. Wait a moment and try again.";
    case 503:
      return "Couldn't verify your linked wallet right now (code: IDENTITY_LOOKUP_FAILED). Try again in a moment.";
    default:
      return "Something went wrong reaching that room.";
  }
}

/** Type guard narrowing an unknown `catch` value to a typed error this
 * module knows how to describe honestly (`LobbyApiError` from `@gom/
 * match`'s lobby routes, or `IdentityMintError` from the identity-minting
 * route — `app/play/online/page.tsx` calls both `mintIdentityToken` and
 * the `lobbyApi.ts` functions from the same `catch` blocks, so a caller
 * here can't assume which one threw). Every other error (a network
 * failure, a thrown non-typed value) gets one last generic, still-honest
 * message rather than crashing the page or a `.message` bearing raw error
 * text — see LESSON: a 429 from the identity route used to fall through
 * to this generic "check your connection" copy, which is misleading (the
 * request reached the server fine and was deliberately refused) — found
 * by stage 4c's rate-limit-spam verification. */
export function describeLobbyFailure(error: unknown): string {
  if (error instanceof LobbyApiError) return lobbyErrorMessage(error);
  if (error instanceof IdentityMintError)
    return identityMintErrorMessage(error);
  return "Could not reach the match server. Check your connection and try again.";
}

/**
 * Finding 11: reads a match ticket's `jti` claim WITHOUT verifying its
 * signature — there is no secret available client-side to do that (only
 * `apps/match`'s Worker can). This is purely so a browser can remember
 * "I already presented a ticket with this exact `jti`" and avoid
 * presenting the SAME (server-side single-use, already-spent) ticket
 * again after a reload — never a security decision, identical in spirit
 * to `gameClient.ts`'s own client-side `clientSeq`/`serverSeq` tracking.
 * The server (`MatchRoom`'s single-use `jti` bookkeeping) remains the
 * sole authority on whether a ticket is actually valid or already used.
 * Returns `null` for anything that doesn't parse as a signed-payload-
 * shaped string with a string `jti` field — treated by callers exactly
 * like "no jti known", never thrown.
 */
export function extractTicketJti(ticket: string): string | null {
  try {
    const payloadB64 = ticket.split(".")[0];
    if (!payloadB64) return null;
    const json = new TextDecoder().decode(base64UrlDecode(payloadB64));
    const parsed: unknown = JSON.parse(json);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { jti?: unknown }).jti === "string"
    ) {
      return (parsed as { jti: string }).jti;
    }
    return null;
  } catch {
    return null;
  }
}

/** `sessionStorage` key this browser records the most recently CONSUMED
 * ticket `jti` under, per match — `sessionStorage` (not `localStorage`)
 * on purpose: this is scoped to "this tab's session for this match", not
 * a permanent cross-session record, and clears itself naturally once the
 * tab/window closes. */
export function consumedTicketStorageKey(matchId: string): string {
  return `gom_pvp_consumed_ticket_jti:${matchId}`;
}
