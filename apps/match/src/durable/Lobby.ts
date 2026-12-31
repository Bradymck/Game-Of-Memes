import { DurableObject } from "cloudflare:workers";
import {
  validateDeckAgainstFormat,
  isStarterDefinitionId,
  type DeckFormat,
} from "@gom/content";
import type { CardDefinition, PlayerId } from "@gom/engine";
import {
  generateJti,
  mintTicket,
  deckEntryDefinitionId,
  WALLET_ADDRESS_PATTERN,
  type DeckEntry,
  type PendingDeckEntry,
  type LobbySeat,
  type LobbyStateResponse,
  type LobbyStatus,
} from "@gom/protocol";
import {
  buildContentRegistry,
  getContentSource,
  type ContentSource,
} from "../content/registry";
import { createViemChainReader } from "../content/chainReader";
import { createWieldVendorTokenFetch } from "../content/wieldClient";
import {
  resolvePendingCards,
  type ResolvePendingDeps,
  type VendorResolveCache,
  type VendorResolvedToken,
} from "../content/resolvePending";
import type { Env } from "../env";
import type { SeedRequestBody } from "./MatchRoom";
import { checkRateLimit } from "../rateLimiterClient";

const LOBBY_EXPIRY_MS = 10 * 60 * 1000;
const TICKET_TTL_SECONDS = 30;

/** Review finding #7 (MINOR, fixed), raised by residual 3 (ops): the
 * per-identity vendor-fetch budget — 120 fetches per 10 minutes,
 * enforced by the SAME authoritative `RateLimiter` DO `index.ts` already
 * uses for every other lobby-route limit (`rateLimiterClient.ts`).
 *
 * Was 60/10min. The round-trip/probe-live data in `STATE.md` ("Ingest =
 * catalog ∪ observed" / re-scan cadence section) shows most REAL rich
 * tokens resolve via this live pending path today (the bulk catalog
 * hasn't observed them yet), which makes this budget load-bearing in
 * completely normal play, not just an abuse guard: a cold `join` for one
 * seat's full 30-pending-card deck alone can spend up to 30, and
 * `handleReady` re-verifies BOTH seats' full decks again at ready time
 * (the per-lobby cache below absorbs same-seat repeats, but the OTHER
 * seat's cards are still a first-time cache miss there) — two seats each
 * joining cold with a full pending deck, then both readying, could
 * legitimately spend close to 60 with ZERO headroom left for a retried
 * request, a re-join, or a slightly larger deck. 120 leaves real
 * headroom for that normal-play worst case while still bounding a script
 * hammering join/ready with fabricated pending refs purely to burn
 * vendor quota (still far below what a real vendor outage/rate-limit on
 * the OTHER side of `wieldClient.ts` could sustain anyway). See
 * `STATE.md`'s residual-3 section for the operational lever
 * (`content:scan-tokens`) that shrinks how often this path is even
 * needed, independent of this budget. */
const VENDOR_FETCH_BUDGET = { capacity: 120, refillPerSecond: 120 / 600 };

/** Review finding #7 (MINOR, fixed): a per-lobby (per-DO-instance),
 * in-memory-only cache of vendor lookups already resolved during THIS
 * lobby's lifetime — never persisted to `ctx.storage`. Deliberately
 * simple: an eviction of this DO instance between `join` and `ready`
 * just costs an extra fetch (falls straight through to a real one),
 * never a correctness issue, so there's no need to pay for durable-
 * storage reads/writes on every single pending-card check just to
 * survive an uncommon eviction. A 10-minute TTL mirrors `LOBBY_EXPIRY_
 * MS` — a stale entry from a lobby's own earlier life is never served
 * past the point the lobby itself would already be `expired`. */
class InMemoryVendorResolveCache implements VendorResolveCache {
  private readonly entries = new Map<
    string,
    { vendor: VendorResolvedToken; cachedAt: number }
  >();
  private readonly ttlMs = LOBBY_EXPIRY_MS;

  private key(contractAddress: string, tokenId: string): string {
    return `${contractAddress.toLowerCase()}:${tokenId}`;
  }

  get(
    contractAddress: string,
    tokenId: string,
  ): VendorResolvedToken | undefined {
    const entry = this.entries.get(this.key(contractAddress, tokenId));
    if (!entry) return undefined;
    if (Date.now() - entry.cachedAt > this.ttlMs) {
      this.entries.delete(this.key(contractAddress, tokenId));
      return undefined;
    }
    return entry.vendor;
  }

  set(
    contractAddress: string,
    tokenId: string,
    vendor: VendorResolvedToken,
  ): void {
    this.entries.set(this.key(contractAddress, tokenId), {
      vendor,
      cachedAt: Date.now(),
    });
  }
}

/**
 * Online/ranked play is pinned to exactly one published `contentVersion`
 * per match. `allowPending: true` (Phase 2c — was `false`): a pending
 * card is now ALLOWED online, but only once `resolvePendingCards` has
 * independently re-derived and confirmed it server-side (see
 * `verifyPendingEntries` below) — the blanket "no pending cards" gate
 * `deck/format.ts`'s own `allowPending: false` used to enforce is
 * replaced by a strictly narrower one: a pending id with no verifiable
 * server-derived proof is still rejected, just via a different path
 * (`verifyPendingEntries` itself, not the format-level check). No banned
 * ids and no starter restriction yet (`policy: "unrestricted"`).
 */
const ONLINE_FORMAT: DeckFormat = Object.freeze({
  name: "online",
  policy: "unrestricted",
  allowPending: true,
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

/** Review finding #2 (BLOCKER, new header): the Worker's own identity
 * verification (`verifyIdentityFromRequest`) also resolves the caller's
 * linked wallet addresses (`IdentityAuthOk.wallets`) — this is the
 * SEPARATE internal channel `index.ts`'s `joinLobby` forwards them
 * through, JSON-encoded (never comma-joined: a wallet address itself
 * never contains a comma, but JSON keeps this header's parsing identical
 * to every other structured value in this codebase rather than a bespoke
 * format for just this one field). Only `handleJoin` reads this — a
 * seat's wallets are captured once, at join, and reused from
 * `LobbySeatState.wallets` for every later re-verification (see that
 * field's own doc comment). Missing on `/internal/join` defaults to `[]`
 * (never trusts a garbled header as "this seat can own anything") —
 * never treated as `[]` meaning `"this is a guest"` specifically, just
 * "no verified wallets on this request." Residual 2 (MEDIUM): a
 * MALFORMED header (present but not a well-formed JSON array of
 * `WALLET_ADDRESS_PATTERN`-shaped addresses) is a DIFFERENT case from
 * "missing" and is now REJECTED outright (401), never silently
 * downgraded to `[]` — see `parseWalletsHeader` below. */
const PLAYER_WALLETS_HEADER = "X-GoM-Player-Wallets";

/** Residual 2 (MEDIUM): `index.ts`'s `joinLobby` only ever forwards
 * `IdentityAuthOk.wallets` here, which is already guaranteed
 * well-formed by `@gom/protocol`'s `verifyIdentity`/`isValidWalletsField`
 * (residual 2's OWN fix, at the identity-token layer) before it's ever
 * JSON-encoded into this header — so this is defense in depth against a
 * channel that isn't reachable from the internet today, not a currently
 * exploitable gap. Still fails CLOSED rather than silently: before this
 * fix, a non-array JSON value or a non-string entry was silently dropped
 * to `[]` (indistinguishable from "this identity has no wallets"), which
 * would make a REAL pending-card ownership claim fail as `TOKEN_NOT_
 * OWNED` instead of surfacing that something upstream sent this DO
 * garbage. A single malformed entry rejects the WHOLE header (never a
 * partial, silently-filtered wallet list) — the caller's exported
 * `ParsedWalletsHeader` result type makes both outcomes explicit at the
 * call site in `fetch()` below. */
export type ParsedWalletsHeader =
  { ok: true; wallets: string[] } | { ok: false };

export function parseWalletsHeader(raw: string | null): ParsedWalletsHeader {
  if (!raw) return { ok: true, wallets: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  if (!Array.isArray(parsed)) return { ok: false };
  const wallets: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "string" || !WALLET_ADDRESS_PATTERN.test(entry)) {
      return { ok: false };
    }
    wallets.push(entry);
  }
  return { ok: true, wallets };
}

interface LobbySeatState {
  playerId: PlayerId;
  /** Review finding #2 (BLOCKER, new field): this seat's identity token's
   * linked wallet addresses, captured at JOIN time (`handleJoin`, from
   * the `PLAYER_WALLETS_HEADER` the Worker forwards after verifying the
   * identity token) and never re-derived from `playerId` — `playerId` is
   * a Privy user id (DID) or a guest id, NEVER a wallet address, and can
   * never be compared against an on-chain `ownerOf` result (see
   * `@gom/protocol`'s `IdentityPayloadSchema` doc comment). Stored here
   * (rather than re-read from a header at ready time) because
   * `handleReady`'s re-verification loop iterates BOTH seats, not just
   * the calling one — the other seat's own wallets have to come from
   * somewhere other than the current request. `[]` for a guest. */
  wallets: string[];
  /** Phase 2c: a full `DeckEntry[]` (plain ids AND pending token
   * references), not just `string[]` — `verifyPendingEntries` needs the
   * token references still attached to re-derive/verify a pending claim
   * at ready time, not just its bare id. */
  deck: DeckEntry[];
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
  deck: DeckEntry[];
}

/**
 * The manifest (never the caller's own claim about which of ITS cards are
 * pending) is the authority: any non-starter id in the deck that isn't in
 * the published manifest is pending by definition. Starter ids are
 * excluded even though they too are absent from `manifest.designs`
 * (they're synthetic, never classified from raw token data) — they are
 * never pending.
 */
function computePendingDefinitionIds(
  deck: readonly DeckEntry[],
  source: ContentSource,
): Set<string> {
  const pending = new Set<string>();
  for (const entry of deck) {
    const definitionId = deckEntryDefinitionId(entry);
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

/** A verification outcome the two call sites (`handleJoin`/`handleReady`)
 * both need: either the merged, server-derived pending definitions for
 * one seat's deck, or an already-built error `Response` to return as-is
 * (status/body chosen per `ResolvePendingFailureCode` — see
 * `resolvePending.ts`'s own doc comment for what each code means). */
type PendingVerification =
  | { ok: true; definitions: Record<string, CardDefinition> }
  | { ok: false; response: Response };

/**
 * Phase 2c: the server-side half of "the server must NOT trust the
 * client" for a pending card. For every id in `pendingIds`, the
 * corresponding `DeckEntry` MUST be a `PendingDeckEntry` object (a plain
 * string claiming a pending id has no proof attached at all — rejected
 * outright as `PENDING_CARD`, the same code the pre-Phase-2c blanket gate
 * used, so existing client error-handling for "this pending card was
 * rejected" still applies). Every entry that does carry a token
 * reference is verified together via `resolvePendingCards` (on-chain
 * ownership + the vendor's resolved metadata + independent
 * classification — see that module's own doc comment).
 */
async function verifyPendingEntries(
  wallets: readonly string[],
  deck: readonly DeckEntry[],
  pendingIds: ReadonlySet<string>,
  /** Lazy: `createViemChainReader`/`createWieldVendorTokenFetch`
   * construction is skipped entirely for the common case (no pending
   * cards in this deck) — measured to matter for real: eagerly building
   * these on every join/ready call (even when never used) measurably
   * slowed down the whole lobby flow once `viem` entered the picture. */
  depsFactory: () => ResolvePendingDeps,
): Promise<PendingVerification> {
  if (pendingIds.size === 0) return { ok: true, definitions: {} };
  const deps = depsFactory();

  const refs: PendingDeckEntry[] = [];
  for (const entry of deck) {
    if (typeof entry === "string") continue;
    if (pendingIds.has(entry.definitionId)) refs.push(entry);
  }
  const missing = [...pendingIds].filter(
    (id) => !refs.some((r) => r.definitionId === id),
  );
  if (missing.length > 0) {
    return {
      ok: false,
      response: new Response(
        JSON.stringify({
          ok: false,
          reason: "PENDING_CARD",
          message:
            "a pending card in this deck has no token reference to verify",
          definitionIds: missing,
        }),
        { status: 422, headers: { "content-type": "application/json" } },
      ),
    };
  }

  const result = await resolvePendingCards(wallets, refs, deps);
  if (result.ok) return { ok: true, definitions: result.definitions };

  // Review finding #7 (MINOR, fixed): `VENDOR_BUDGET_EXCEEDED` is a real
  // rate limit, not a validation failure — HTTP 429, same convention
  // `index.ts` already uses for every other rate-limited lobby route.
  const status =
    result.code === "VENDOR_FETCH_FAILED"
      ? 502
      : result.code === "VENDOR_BUDGET_EXCEEDED"
        ? 429
        : 422;
  return {
    ok: false,
    response: new Response(
      JSON.stringify({
        ok: false,
        reason: result.code,
        message: result.message,
        contractAddress: result.contractAddress,
        tokenId: result.tokenId,
      }),
      { status, headers: { "content-type": "application/json" } },
    ),
  };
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
  /** Review finding #7 (MINOR, fixed): lives for this DO instance's
   * lifetime — see `InMemoryVendorResolveCache`'s own doc comment for
   * why in-memory (never `ctx.storage`) is the right trade-off here. */
  private readonly vendorResolveCache = new InMemoryVendorResolveCache();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private async getState(): Promise<LobbyState | null> {
    return (await this.ctx.storage.get<LobbyState>("lobby")) ?? null;
  }

  private async putState(lobby: LobbyState): Promise<void> {
    await this.ctx.storage.put("lobby", lobby);
  }

  /** Fresh per call — cheap (no connection is opened at construction
   * time; `viem`'s `http()` transport and the vendor `fetch` wrapper are
   * both request-scoped), and `this.env` never changes for the lifetime
   * of this instance anyway. `playerId` (review finding #7, new param)
   * keys the per-identity vendor-fetch budget — the cache, unlike the
   * budget, is shared across every seat in this lobby (a vendor lookup
   * for a given token doesn't change depending on who's asking). */
  private pendingDeps(
    source: ContentSource,
    playerId: PlayerId,
  ): ResolvePendingDeps {
    return {
      chain: createViemChainReader(this.env.GOM_BASE_RPC_URL),
      vendorFetch: createWieldVendorTokenFetch(this.env.WIELD_API_KEY),
      contentVersion: source.contentVersion,
      cache: this.vendorResolveCache,
      budgetCheck: () =>
        checkRateLimit(
          this.env,
          `vendor-fetch:sub:${playerId}`,
          VENDOR_FETCH_BUDGET,
        ),
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const playerId = request.headers.get(PLAYER_ID_HEADER);

    if (url.pathname === "/internal/create" && request.method === "POST") {
      return this.handleCreate(url.searchParams.get("roomCode") ?? "");
    }
    if (url.pathname === "/internal/join" && request.method === "POST") {
      if (!playerId) return new Response("missing player id", { status: 400 });
      const walletsResult = parseWalletsHeader(
        request.headers.get(PLAYER_WALLETS_HEADER),
      );
      // Residual 2 (MEDIUM): fail closed on a malformed wallets header —
      // see `parseWalletsHeader`'s own doc comment for why this never
      // silently falls back to `[]`.
      if (!walletsResult.ok) {
        return new Response(
          JSON.stringify({ ok: false, reason: "MALFORMED_WALLETS" }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      }
      return this.handleJoin(
        playerId,
        walletsResult.wallets,
        await request.json(),
      );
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
    wallets: readonly string[],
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
    // check.
    //
    // Phase 2c ORDERING (deliberate — verify BEFORE the structural
    // check, not after): `validateDeckAgainstFormat`'s own base
    // `validateDeck` rejects ANY id absent from the registry as
    // `UNKNOWN_CARD`, unconditionally — a pending id is by definition
    // absent from the PUBLISHED registry (`buildContentRegistry(source)`
    // alone), so running the structural check first would reject every
    // real pending card as unknown before ever reaching the pending-
    // specific path. `verifyPendingEntries` runs first, independently
    // re-deriving each pending id's REAL `CardDefinition` (or failing
    // closed) — those derived definitions are then merged into the
    // registry the structural check actually runs against, so a
    // VERIFIED pending id is `UNKNOWN_CARD`-safe (it's now a real,
    // known definition) while an unverified one never gets this far at
    // all. Short-circuits with zero network/chain calls for the common
    // case (a starter/published-only deck — `pendingDefinitionIds` is
    // empty), so the documented online e2e path (starter decks) never
    // pays this cost.
    const source = getContentSource(this.env);
    const definitionIds = deck.map(deckEntryDefinitionId);
    const pendingDefinitionIds = computePendingDefinitionIds(deck, source);

    const verification = await verifyPendingEntries(
      wallets,
      deck,
      pendingDefinitionIds,
      () => this.pendingDeps(source, playerId),
    );
    if (!verification.ok) return verification.response;

    const registry = buildContentRegistry(
      source,
      Object.values(verification.definitions),
    );
    const deckCheck = validateDeckAgainstFormat(
      definitionIds,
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
      // `wallets` is refreshed too (review finding #2) — a re-join
      // presents a freshly-verified identity token, so its wallet list is
      // at least as current as the one already on file.
      lobby.seats[playerId] = {
        ...lobby.seats[playerId]!,
        deck,
        wallets: [...wallets],
      };
      await this.putState(lobby);
      return this.stateResponse(lobby, playerId, 200);
    }

    // Finding 4 (SELF_MATCH): about to add a SECOND, genuinely new seat —
    // refuse outright if the joining identity already occupies the OTHER
    // seat. Under this lobby's normal invariant (seatOrder and seats are
    // always mutated together, above) this can never actually be reached
    // via the ordinary join path — the `lobby.seats[playerId]` check just
    // above already catches "the same identity, again" first. This is
    // explicit, redundant defense-in-depth on purpose: the leaderboard's
    // sybil-resistance (see gom_leaderboard's eligibility gate) should
    // never rest ENTIRELY on that one early-return staying correct
    // through every future refactor of how seats are tracked — a match
    // seeded with the same identity in both chairs is exactly the
    // exploit this closes, so it's checked here directly rather than
    // only incidentally.
    if (lobby.seatOrder.includes(playerId)) {
      return new Response(JSON.stringify({ ok: false, reason: "SELF_MATCH" }), {
        status: 409,
      });
    }

    if (lobby.seatOrder.length >= 2) {
      return new Response(JSON.stringify({ ok: false, reason: "FULL" }), {
        status: 409,
      });
    }

    lobby.seatOrder.push(playerId);
    lobby.seats[playerId] = {
      playerId,
      wallets: [...wallets],
      deck,
      ready: false,
      ticket: null,
    };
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
    // Phase 2c: re-verified at ready time too, for BOTH seats — not just
    // re-checked structurally, but re-run through `verifyPendingEntries`
    // again (ownership can change between join and ready). Same ordering
    // rule as `handleJoin`: every seat's pending cards must be verified
    // and merged into the registry BEFORE the structural
    // `validateDeckAgainstFormat` check runs, or a real verified pending
    // id would still fail `UNKNOWN_CARD` (absent from the published-only
    // registry). The merged, server-derived definitions from every seat
    // are what actually seed the match (`derivedDefinitions` below).
    let derivedDefinitions: Record<string, CardDefinition> = {};
    let pendingFailureResponse: Response | null = null;
    const pendingIdsBySeat = new Map<PlayerId, Set<string>>();
    for (const id of lobby.seatOrder) {
      const seat = lobby.seats[id]!;
      const seatDeck = seat.deck;
      const pendingDefinitionIds = computePendingDefinitionIds(
        seatDeck,
        source,
      );
      pendingIdsBySeat.set(id, pendingDefinitionIds);

      // Review finding #2: each seat's OWN stored wallets (from its own
      // join-time identity token) — never the CALLING player's, since
      // this loop re-verifies BOTH seats regardless of who called ready.
      const verification = await verifyPendingEntries(
        seat.wallets,
        seatDeck,
        pendingDefinitionIds,
        () => this.pendingDeps(source, id),
      );
      if (!verification.ok) {
        pendingFailureResponse ??= verification.response;
      } else {
        derivedDefinitions = {
          ...derivedDefinitions,
          ...verification.definitions,
        };
      }
    }
    if (pendingFailureResponse) return pendingFailureResponse;

    const registry = buildContentRegistry(
      source,
      Object.values(derivedDefinitions),
    );
    const deckErrors: Record<PlayerId, unknown> = {};
    for (const id of lobby.seatOrder) {
      const seatDeck = lobby.seats[id]!.deck;
      const definitionIds = seatDeck.map(deckEntryDefinitionId);
      const result = validateDeckAgainstFormat(
        definitionIds,
        registry,
        ONLINE_FORMAT,
        undefined,
        { pendingDefinitionIds: pendingIdsBySeat.get(id)! },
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
        {
          id: p1,
          deck: lobby.seats[p1]!.deck.map(deckEntryDefinitionId),
        },
        {
          id: p2,
          deck: lobby.seats[p2]!.deck.map(deckEntryDefinitionId),
        },
      ],
      derivedDefinitions,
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
