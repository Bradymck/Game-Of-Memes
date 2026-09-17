# @gom/match

Cloudflare Worker + Durable Objects match server. Stage 4a
(`packages/protocol` + this package) is built, fully tested, and
**local-only** — nothing here has ever been deployed, and no Cloudflare
account/`wrangler login` is required to build or test it. Stage 4b (the
`apps/web` client, `/api/match/ticket`, lobby UI) is not built yet.

See `docs/TDD.md` ("Match server") and
`docs/adr/002-durable-objects-match-server.md` for the design, and
`STATE.md`'s "What Phase 4 changed" section for exactly what stage 4a
implemented and tested.

## What's here

- `src/index.ts` — the Worker's HTTP router: `POST /lobby`,
  `POST /lobby/:code/join`, `POST /lobby/:code/ready`,
  `GET /lobby/:code`, and `GET /match/:id/ws` (the WebSocket upgrade).
- `src/durable/Lobby.ts` — room-code lobby state machine
  (`waiting -> connected -> ready -> started -> expired`).
- `src/durable/MatchRoom.ts` — the authoritative match server: every
  game-rule decision goes through `@gom/engine`'s real `applyCommand`/
  `createMatch`/`view`/`projectEvents`, never re-derived here.
- `src/auth/ticket.ts` — HMAC-SHA256 match tickets (Web Crypto, no JWT
  library) and rotating reconnect tokens.
- `src/durable/timers.ts` — the earliest-deadline record behind
  `MatchRoom`'s one alarm (turn timeout, disconnect grace, room expiry).
- `src/content/registry.ts` — the (currently starter-set-only) content
  source `MatchRoom`/`Lobby` build a `ContentRegistry` from; Phase 2's
  real content pipeline swaps this one function's implementation.

## Local development

Requires `pnpm` at `/Users/ari/.hermes/node/bin/pnpm` (or any pnpm on
`PATH`) and Node >= 22. No Cloudflare account, API token, or
`wrangler login` needed for anything below.

```bash
# from the repo root, or this directory
pnpm --filter @gom/match typecheck
pnpm --filter @gom/match lint
pnpm --filter @gom/match test        # @cloudflare/vitest-pool-workers, local Miniflare
pnpm --filter @gom/match build       # `wrangler deploy --dry-run` — bundles only, never deploys
pnpm --filter @gom/match dev         # `wrangler dev` — local dev server, still no account needed
```

`wrangler dev` needs two env vars it reads from `.dev.vars` (gitignored —
copy `.dev.vars.example` and fill in any local values; these are never
real secrets for local dev):

- `TICKET_HMAC_SECRET` — any long random string.
- `ALLOWED_ORIGINS` — comma-separated list of Origins allowed to open a
  match WebSocket (e.g. `http://localhost:3000` when running next to
  `apps/web`'s `next dev`).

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

## Wire API (what stage 4b's client must implement against)

HTTP (lobby):

| Method | Path | Body | Response |
|---|---|---|---|
| `POST` | `/lobby` | — | `CreateLobbyResponse {roomCode, lobbyId}` |
| `POST` | `/lobby/:code/join` | `JoinLobbyRequest {playerId, deck}` | `LobbyStateResponse` |
| `POST` | `/lobby/:code/ready` | `ReadyRequest {playerId}` | `LobbyStateResponse` (carries `ticket` once this call completes the pair) |
| `GET` | `/lobby/:code?playerId=` | — | `LobbyStateResponse` (carries the caller's own `ticket` once available) |

All shapes are `packages/protocol`'s zod schemas — import and `.parse()`
them, don't hand-roll matching types.

WebSocket: `GET /match/:matchId/ws?playerId=<id>`, `Sec-WebSocket-Protocol:
gom.v1, ticket.<token>` (fresh connect, from a lobby `ticket`) or `gom.v1,
reconnect.<token>` (reconnect, from a prior `welcome`'s `reconnectToken`).
Server messages: `welcome` (on every successful connect/reconnect — full
`PlayerView` + `reconnectToken`), `events` (`serverSeq`, optional
`ackClientSeq`, projected `MatchEvent[]`), `resync` (full `PlayerView`,
in answer to a client `{type:"resync"}` request), `rejected`
(`clientSeq`, `code`, `reason` — command was well-formed but illegal or
mis-addressed), `error` (malformed/unsupported-version frame). Client
sends `ClientMessage {v, clientSeq, matchId, command}` for game actions,
or `{type:"since", v, lastSeenSeq}` for a reconnect tail.
