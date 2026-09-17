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
2. A dev-only guest flow (behind its own explicit flag, e.g.
   `NEXT_PUBLIC_DEV_GUEST_IDS`) may mint one for a `guest:<uuid>` id
   without a wallet, for local/staging testing only — never enabled by
   default, never in anything resembling production.
3. Payload shape (`@gom/protocol`'s `IdentityPayloadSchema`):
   ```ts
   { sub: string;   // wallet address (lowercased) or "guest:<uuid>"
     iat: number;   // unix seconds, issued-at
     exp: number;   // unix seconds, expiry — short TTL, e.g. 15 minutes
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

## Wire API (what stage 4b's client must implement against)

HTTP (lobby) — every route below requires `Authorization: Bearer
<identity token>`; none of them accept a `playerId` in a body/query
anymore (the verified identity is the only source of truth for who is
acting):

| Method | Path | Body | Response |
|---|---|---|---|
| `POST` | `/lobby` | — | `CreateLobbyResponse {roomCode, lobbyId}` |
| `POST` | `/lobby/:code/join` | `JoinLobbyRequest {deck}` | `LobbyStateResponse` |
| `POST` | `/lobby/:code/ready` | `ReadyRequest {}` | `LobbyStateResponse` (carries `ticket` once this call completes the pair) |
| `GET` | `/lobby/:code` | — | `LobbyStateResponse` (carries the caller's own `ticket` once available) |

All shapes are `packages/protocol`'s zod schemas — import and `.parse()`
them, don't hand-roll matching types. `LobbyStateResponse.seats` never
names a raw player id: each entry is `{seat: "p1"|"p2", ready, hasTicket,
you}`, `you` relative to the caller's own verified identity.

WebSocket: `GET /match/:matchId/ws` (no `?playerId=` query param — the
identity token supplies it), `Sec-WebSocket-Protocol: gom.v1,
identity.<token>, ticket.<token>` for a FRESH connect (the single-use
ticket from a lobby `ready`), or `gom.v1, identity.<token>` alone (no
ticket segment) for a RECONNECT. The 101 response echoes `Sec-WebSocket-
Protocol: gom.v1`. Server messages: `welcome` (on every successful
connect/reconnect — full `PlayerView`; no longer carries a reconnect
token — see below), `events` (`serverSeq`, optional `ackClientSeq`,
projected `MatchEvent[]`), `resync` (full `PlayerView`, in answer to a
client `{type:"resync"}` request), `rejected` (`clientSeq`, `code`,
`reason` — command was well-formed but illegal, mis-addressed, out of
sequence, rate-limited, or server-only), `duplicate` (`clientSeq` — an
exact retry of the already-applied command, acked without re-running it),
`error` (malformed/unsupported-version/oversized frame). Client sends
`ClientMessage {v, clientSeq, matchId, command}` for game actions
(`clientSeq` must be exactly the next expected value —
`lastAppliedClientSeq + 1` — or it's rejected as `STALE_SEQ`/`FUTURE_SEQ`;
an exact repeat of the last applied value gets `duplicate`, never
`events`), or `{type:"since", v, lastSeenSeq}` for a reconnect tail
(`lastSeenSeq: -1` means "I've seen nothing yet" and returns the full
tail from the beginning).
