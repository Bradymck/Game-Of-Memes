# @gom/match

Cloudflare Worker + Durable Objects match server. Stage 4a
(`packages/protocol` + this package) is built, fully tested, and
**local-only** — nothing here has ever been deployed, and no Cloudflare
account/`wrangler login` is required to build or test it. Stage 4b (the
`apps/web` client, `/api/identity/token`, `/api/match/ticket`, lobby UI)
is not built yet.

See `docs/TDD.md` ("Match server") and
`docs/adr/002-durable-objects-match-server.md` for the design, and
`STATE.md`'s "What Phase 4 changed" section for exactly what stage 4a
implemented and tested (including the stage-4a-hardening pass that closed
15 independently-reviewed findings: identity-gated lobby routes, an
authoritative rate limiter, and several match-server correctness fixes).

## What's here

- `src/index.ts` — the Worker's HTTP router: `POST /lobby`,
  `POST /lobby/:code/join`, `POST /lobby/:code/ready`,
  `GET /lobby/:code`, and `GET /match/:id/ws` (the WebSocket upgrade).
  Every lobby route requires a verified identity token; CORS (including
  `OPTIONS` preflight) and an `Origin` allowlist gate every `/lobby*`
  request and the WS upgrade.
- `src/durable/Lobby.ts` — room-code lobby state machine
  (`waiting -> connected -> ready -> started -> expired`). Seats are
  identified ONLY by the verified identity the Worker forwards; the wire
  response never names either seat's real player id (seat labels `p1`/
  `p2` plus a `you` marker instead).
- `src/durable/MatchRoom.ts` — the authoritative match server: every
  game-rule decision goes through `@gom/engine`'s real `applyCommand`/
  `createMatch`/`view`/`projectEvents`, never re-derived here — including
  a 3-strike turn timeout (`Timeout` command) and a room-expiry safety net
  (`Abort` command, no-fault draw), both first-class engine transitions.
- `src/durable/RateLimiter.ts` — a small, authoritative per-key token-
  bucket Durable Object backing every lobby HTTP route and the WS upgrade
  (replaces a per-Worker-isolate in-memory bucket, which wasn't a global
  limit).
- `src/auth/identity.ts` — HMAC-SHA256 identity tokens (Web Crypto, no JWT
  library) — see "Identity token contract for stage 4b" below.
- `src/auth/ticket.ts` — HMAC-SHA256 single-use match tickets, domain-
  separated from identity tokens via a distinct `aud` claim.
- `src/durable/timers.ts` — the earliest-deadline record behind
  `MatchRoom`'s one alarm (turn timeout, disconnect grace, mulligan
  deadline, room expiry).
- `src/content/registry.ts` — the (currently starter-set-only) content
  source `MatchRoom`/`Lobby` build a `ContentRegistry` from; Phase 2's
  real content pipeline swaps this one function's implementation.
- `src/persistence/supabaseWriter.ts` — Phase 6: writes a completed
  match's result + event log + command log to Supabase over raw
  `fetch`/PostgREST (no SDK), idempotent by primary key. See "Persistence
  (Phase 6)" below and `STATE.md`'s "What Phase 6 changed" section for
  the full design (schema, flush trigger, retry/backoff, the replay
  guarantee).

## Local development

Requires `pnpm` (any pnpm on `PATH`; the repo pins `pnpm@9.15.9` in the
root `package.json`) and Node >= 22. No Cloudflare account, API token, or
`wrangler login` needed for anything below.

```bash
# from the repo root, or this directory
pnpm --filter @gom/match typecheck
pnpm --filter @gom/match lint
pnpm --filter @gom/match test        # @cloudflare/vitest-pool-workers, local Miniflare
pnpm --filter @gom/match build       # `wrangler deploy --dry-run` — bundles only, never deploys
pnpm --filter @gom/match dev         # `wrangler dev` — local dev server, still no account needed
```

`wrangler dev` needs env vars it reads from `.dev.vars` (gitignored — copy
`.dev.vars.example` and fill in any local values; these are never real
secrets for local dev):

- `TICKET_HMAC_SECRET` — any long random string.
- `IDENTITY_HMAC_SECRET` — any long random string, DIFFERENT from
  `TICKET_HMAC_SECRET` (see "Identity token contract" below).
- `ALLOWED_ORIGINS` — comma-separated list of Origins allowed to hit a
  `/lobby*` route or open a match WebSocket (e.g. `http://localhost:3000`
  when running next to `apps/web`'s `next dev`).
- `ALLOW_NO_ORIGIN` — leave unset. Only for local tooling (`curl`, a
  native WebView) that legitimately sends no `Origin` header at all; with
  `ALLOWED_ORIGINS` configured, a request with no `Origin` is refused by
  default.
- `WIELD_API_KEY` — Phase 2c: sent as the `API-KEY` header when
  `resolvePending.ts` independently re-derives a claimed PENDING card's
  real design from the vendor's per-token resolved-metadata endpoint
  (`content/wieldClient.ts`). Same key as `packages/content`'s
  `WIELD_API_KEY` and `apps/web`'s `WIELD_API_KEY` — export it from your
  secret store into this env var name. A real deployment sets this via
  `wrangler secret put WIELD_API_KEY`, never `.dev.vars`.
- `GOM_BASE_RPC_URL` — optional Base mainnet RPC URL (`content/
  chainReader.ts`'s on-chain ownership/rarity verification for a pending
  card claim). Falls back to Base's public RPC (`https://mainnet.base.org`)
  when unset.
- `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` — **Phase 6, optional.**
  The dedicated Game of Memes Supabase project (ref
  `hvxgsrvuviawhhcoqwhz`) — never the old shared project. Both unset
  (the default for local dev and every test in this suite) makes match
  persistence a graceful no-op, logged once — see
  `src/persistence/supabaseWriter.ts`'s doc comment. Real values live in
  Keychain only (`gom-dedicated-supabase-url`, `gom-dedicated-supabase-
  service-role-key`, account `openclaw`) — read them into your shell,
  never into `.dev.vars` or any other file:

  ```bash
  SUPABASE_URL=$(security find-generic-password -a openclaw -s gom-dedicated-supabase-url -w) \
  SUPABASE_SERVICE_ROLE_KEY=$(security find-generic-password -a openclaw -s gom-dedicated-supabase-service-role-key -w) \
  pnpm --filter @gom/match exec wrangler dev --var SUPABASE_URL:"$SUPABASE_URL" --var SUPABASE_SERVICE_ROLE_KEY:"$SUPABASE_SERVICE_ROLE_KEY"
  ```

The test suite (`pnpm test`) does **not** read `.dev.vars` — it supplies
its own fixed test-only constants directly in `vitest.config.ts`, so a
fresh checkout with no `.dev.vars` file still has a fully green test run.

### Running next to `apps/web`

```bash
# terminal 1
pnpm --filter @gom/match dev      # http://localhost:8787 by default

# terminal 2
pnpm --filter @gom/web dev        # http://localhost:3000
```

Stage 4b is what actually wires `apps/web` to this Worker (a
`NEXT_PUBLIC_PVP_DEV`-gated lobby UI + `GameClient` over the WebSocket
contract below) — until then, this Worker has no client.

## Persistence (Phase 6)

On `MatchEnded`, `MatchRoom` flushes the match's result + full event log
+ full command log to the dedicated Game of Memes Supabase project (see
`STATE.md`'s "What Phase 6 changed" for the full design). Summary:

- **What's persisted:** one `gom_matches` row (meta + `winner_id`/
  `end_reason`/`turn_count`/`final_state_hash`), every `gom_match_events`
  row (the raw event log, for humans/debugging), every
  `gom_match_commands` row (the ACTUAL replay input — `@gom/engine`'s
  `replay()` folds Commands, not Events). Only COMPLETED matches — no
  partial/periodic flush of an in-progress one.
- **Replay guarantee:** `createMatch(...)` from `gom_matches`' own
  columns, then fold `gom_match_commands` (by `cmd_seq`) through
  `applyCommand`, reproduces `gom_matches.final_state_hash` exactly.
- **Idempotency:** every insert is `ON CONFLICT DO NOTHING` by primary
  key (safe to resend); `gom_player_stats` is maintained by a DB trigger
  on `gom_matches` insert (only fires once, ever, per match) rather than
  by this Worker directly. A KV flag additionally short-circuits a repeat
  flush attempt before it makes any network call at all.
- **Retry:** on failure, schedules a retry via this file's existing
  single-alarm mechanism (`timers.ts`'s `flushRetryAt`), exponential
  backoff capped at 5 minutes. Never blocks a player's own game events on
  the flush.
- **Unconfigured = graceful no-op:** with `SUPABASE_URL`/
  `SUPABASE_SERVICE_ROLE_KEY` unset (the default everywhere in this
  repo), persistence silently no-ops and logs a warning once per Worker
  isolate — the match still completes normally for both players.

## Identity token contract for stage 4b

Every lobby HTTP route and the match WebSocket upgrade require a signed
**identity token** proving "this caller is player X" — before this
existed, every lobby route trusted whatever `playerId` a caller supplied
in a body or query string, letting anyone who learned a room code read
both seats' identities, join/ready as the other seat, and harvest their
match ticket.

**Stage 4b's Next.js route is the ONLY place that may mint one.**
`apps/match` never mints its own — it only verifies tokens handed to it,
against `IDENTITY_HMAC_SECRET` (a Worker secret in any real deployment,
shared out-of-band with the Next.js route; never checked into a repo,
never a client-visible `NEXT_PUBLIC_*` value).

1. Verify the caller's wallet login first (SIWE or equivalent) — an
   identity token must never be mintable for an unauthenticated caller.
2. A dev-only guest flow may mint one for a `guest:<uuid>` id without a
   wallet, for local/staging testing only — never enabled by default,
   never in anything resembling production. Stage 4b1 built this as
   `apps/web`'s server-only `PVP_DEV_GUESTS` flag (never a
   `NEXT_PUBLIC_*`-prefixed, client-visible one — a security fix in stage
   4d closed exactly that gap); see `lib/identity/handleIdentityRequest.
   ts::isDevGuestModeEnabled`'s doc comment in `apps/web` (including why
   an additional `NODE_ENV` gate was investigated and dropped) and the
   root `README.md`'s "Local PVP (dev)" section.
3. Payload shape (`@gom/protocol`'s `IdentityPayloadSchema`):
   ```ts
   { sub: string;   // wallet address (lowercased) or "guest:<uuid>"
     iat: number;   // unix seconds, issued-at — must not be in the future
                     // (beyond a small clock-skew allowance)
     exp: number;   // unix seconds, expiry — short TTL; see the TTL
                     // contract below for the hard ceiling
     aud: "gom-lobby"; }
   ```
4. Sign with `HMAC-SHA256` over `<base64url(JSON payload)>`, producing
   `<payload>.<signature>` (see `src/auth/webCrypto.ts::signPayload` for
   the exact algorithm — Web Crypto only, no JWT library, not a JWT: no
   header, no alg-confusion surface).
5. Send it as `Authorization: Bearer <token>` on every lobby HTTP request,
   and as `identity.<token>` in `Sec-WebSocket-Protocol` for the match
   WebSocket (see the wire API below) — both for a fresh connect AND a
   reconnect (reconnect no longer uses a separate token at all; see
   `STATE.md`'s "Residual limits" for why).
6. Re-mint (refresh) before `exp` — there is no refresh endpoint on
   `apps/match`'s side; that's entirely stage 4b's Next.js route's job.

`aud: "gom-lobby"` is a domain separator: `src/auth/ticket.ts`'s match
tickets use `aud: "gom-match"` instead, and each verifier rejects the
other's `aud` outright — a leaked identity token can never be replayed as
a match ticket, and vice versa.

### Token/ticket TTL contract (minting rule for stage 4b)

`verifyIdentity`/`verifyTicket` (`src/auth/identity.ts`,
`src/auth/ticket.ts`) enforce hard ceilings that stage 4b's minting route
must mint well under, not just an `exp` in the past:

- **Identity tokens**: `exp - iat` must not exceed
  `IDENTITY_MAX_TTL_SECONDS` (default **600s / 10 minutes**), and `exp`
  itself must not sit more than that far beyond the verifier's own clock
  either (defense in depth against a verifier with a slow/behind clock).
  Mint for a few minutes, well under the ceiling — 10 minutes is the hard
  cap, not the normal value.
- **Match tickets**: same discipline, much shorter —
  `TICKET_MAX_TTL_SECONDS` (default **120s / 2 minutes**). `Lobby.ts`
  mints these itself (not stage 4b) with a 30s TTL today, comfortably
  under the ceiling.
- **`iat` is required and checked** on both: a token/ticket whose `iat`
  claims to be further in the future than a small clock-skew allowance is
  rejected (`IAT_INVALID`), and one whose `exp - iat` (or whose `exp`
  relative to the verifier's own clock) exceeds its ceiling is rejected
  (`TTL_EXCEEDED`) — even if `exp` itself hasn't arrived yet. This closes
  the gap where `exp` alone was the only check: a misconfigured or
  compromised minter could previously hand out a token valid for days and
  this verifier had no way to notice.
- Refresh (re-mint) via stage 4b's Next.js route before a token's `exp` —
  there is no refresh endpoint on `apps/match`'s side, and re-minting is
  the only way to extend a session past one ceiling.

### Stage 4b1: `apps/web`'s env vars (names only)

Stage 4b1 built `apps/web/app/api/lobby/identity/route.ts` — the minting
route this whole section describes. Its own env vars (real values live in
Keychain/deployment config, never this repo — see `credentials.md`):

- `PRIVY_APP_ID` / `PRIVY_APP_SECRET` — server-side `@privy-io/server-auth`
  credentials for verifying a caller's Privy login before minting anything
  for them. NOT the same as `NEXT_PUBLIC_PRIVY_APP_ID` (the client-side
  Privy app id, already public).
- `LOBBY_IDENTITY_SECRET` — server-only HMAC secret. Must be the EXACT
  same value this Worker is configured with as `IDENTITY_HMAC_SECRET`
  above — shared out-of-band (e.g. the same Keychain entry read by both
  deploy scripts), never guessed independently for each side.
- `NEXT_PUBLIC_MATCH_SERVER_URL` — this Worker's base URL (e.g.
  `http://localhost:8787` for local dev), read by `apps/web/lib/
  matchServerConfig.ts`.
- `NEXT_PUBLIC_PVP_DEV` — the Milestone B dev flag (must be exactly
  `"true"`, checked by `matchServerConfig.ts::isPvpDevEnabled`) gating
  both the PVP-online lobby UI/routes and the identity route's no-Privy-
  login dev guest path (a `guest:<uuid>` id bound to a signed HttpOnly
  cookie — never a client-chosen id; see `apps/web/lib/identity/
  guestCookie.ts`).

## Wire API (what stage 4b's client must implement against)

HTTP (lobby) — every route below requires `Authorization: Bearer
<identity token>`; none of them accept a `playerId` in a body/query
anymore (the verified identity is the only source of truth for who is
acting):

| Method | Path | Body | Response |
|---|---|---|---|
| `POST` | `/lobby` | — | `CreateLobbyResponse {roomCode, lobbyId}` |
| `POST` | `/lobby/:code/join` | `JoinLobbyRequest {deck}` (Phase 2c: each entry is a plain definitionId string, OR a `PendingDeckEntry {definitionId, contractAddress, tokenId}` for a card not yet in the published manifest) | `LobbyStateResponse` |
| `POST` | `/lobby/:code/ready` | `ReadyRequest {}` | `LobbyStateResponse` (carries `ticket` once this call completes the pair) |
| `GET` | `/lobby/:code` | — | `LobbyStateResponse` (carries the caller's own `ticket` once available) |

All shapes are `packages/protocol`'s zod schemas — import and `.parse()`
them, don't hand-roll matching types. `LobbyStateResponse.seats` never
names a raw player id: each entry is `{seat: "p1"|"p2", ready, hasTicket,
you}`, `you` relative to the caller's own verified identity.

Phase 2c pending-card verification: a `PendingDeckEntry` in `join`'s
`deck` is NEVER trusted on its own — `Lobby.ts` calls `content/
resolvePending.ts`, which independently verifies on-chain ownership
(`content/chainReader.ts`) and the vendor's own resolved design
(`content/wieldClient.ts`) for the named token, then checks the
re-derived id against the client's claim. A mismatch/failure rejects the
`join` (or `ready`) call with one of: `PENDING_CARD` (422 — a pending id
with no token reference attached at all), `TOKEN_NOT_OWNED` (422 — not
owned by this seat, or unopened), `INVALID_DECK_CLAIM` (422 — the claimed
id doesn't match the server-derived one), `COLLECTION_NOT_CLASSIFIABLE`
(422 — the contract isn't a registered/classifiable collection), or
`VENDOR_FETCH_FAILED` (502 — the vendor's resolved-metadata fetch
failed). On success, every verified pending card's real `CardDefinition`
is merged into the match's registry and shipped to BOTH clients in
`welcome`/`resync` as an additive `definitions: Record<id,
CardDefinition>` field (present only when non-empty) — see `@gom/
protocol`'s `serverMessage.ts` doc comment.

WebSocket: `GET /match/:matchId/ws` (no `?playerId=` query param — the
identity token supplies it), `Sec-WebSocket-Protocol: gom.v1,
identity.<token>, ticket.<token>` for a FRESH connect (the single-use
ticket from a lobby `ready`), or `gom.v1, identity.<token>` alone (no
ticket segment) for a RECONNECT. The 101 response echoes `Sec-WebSocket-
Protocol: gom.v1`. Server messages: `welcome` (on every successful
connect/reconnect — full `PlayerView`, `serverSeq` the current high-water
mark; no longer carries a reconnect token — see below), `events`
(`serverSeq`, optional `ackClientSeq`, projected `MatchEvent[]`), `resync`
(full `PlayerView`, in answer to a client `{type:"resync"}` request),
`rejected` (`code`, `reason`, and `clientSeq` when one was known — see
below), `duplicate` (`clientSeq` — an exact retry of the already-applied
command, acked without re-running it), `error` (reserved for exceptional
server-side failures outside the codified `rejected` codes; not currently
emitted by anything in this package). `welcome`/`events`/`resync`'s
`serverSeq` is `-1` on the (structurally unreachable once a match is
seeded, but schema-legal) case of "no events exist yet" — never clamped
to `0`, which would be indistinguishable from "one event exists, at
serverSeq 0".

`rejected.code` covers both illegal-but-well-formed commands (the
engine's own error codes — wrong turn, insufficient mana, etc.) and
protocol/transport-level rejections `MatchRoom` produces itself before a
command ever reaches the engine: `FRAME_TOO_LARGE` (the 16 KB frame cap),
`MALFORMED_MESSAGE` (unparseable JSON or a schema-invalid client
message), `PROTOCOL_VERSION_MISMATCH`, `MATCH_NOT_FOUND` (a message
addressed to a different `matchId` than this connection's), `WRONG_SEAT`,
`STALE_SEQ`/`FUTURE_SEQ`, `RATE_LIMITED`, and `SERVER_ONLY_COMMAND`. The
four transport-level codes that can fire before a validated
`ClientMessage` exists (`RATE_LIMITED`, `FRAME_TOO_LARGE`,
`MALFORMED_MESSAGE`, `PROTOCOL_VERSION_MISMATCH`) carry no `clientSeq` —
that field is optional on `rejected` for exactly this reason. The
per-seat message rate limit (`RATE_LIMITED`) is checked FIRST, before a
frame is even sized or decoded — a `{type:"since"}`/`{type:"resync"}`
request costs a token exactly like a real command.

Client sends `ClientMessage {v, clientSeq, matchId, command}` for game
actions (`clientSeq` must be exactly the next expected value —
`lastAppliedClientSeq + 1` — or it's rejected as `STALE_SEQ`/`FUTURE_SEQ`;
an exact repeat of the last applied value gets `duplicate`, never
`events`), or `{type:"since", v, lastSeenSeq}` for a reconnect tail
(`lastSeenSeq: -1` means "I've seen nothing yet" and returns the full
tail from the beginning).

## Rate limiting (finding 9, residual 4)

Every lobby HTTP route and the WS upgrade are gated by the authoritative
`RateLimiter` Durable Object TWICE: an IP-keyed bucket BEFORE identity is
verified (so an unauthenticated flood is metered before the Worker does
any verification work), then a second bucket keyed by the now-verified
identity's `sub` AFTER verification (so two distinct callers who happen
to share an IP — NAT, VPN, a mobile carrier — or who both lack a
`CF-Connecting-IP` header can't starve each other's budget). A caller
with no `CF-Connecting-IP` header collapses onto a single, deliberately
much stricter `<route>:no-ip` bucket instead of the old shared "unknown"
key running at full per-route capacity.
