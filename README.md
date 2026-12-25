# Game of Memes

A Hearthstone-style card game on Base: your VibeMarket NFT packs load as
playable cards. Solo play (against a local AI) is public and real. Online
PVP — two humans playing a full authoritative match through a Cloudflare
Worker match server — exists and is tested end-to-end, but only behind a
dev flag (`NEXT_PUBLIC_PVP_DEV`); see "Local PVP (dev)" below. Nothing here
has been deployed publicly, and there is no on-chain settlement or token
reward — see `STATE.md` for exactly what runs today versus what's planned,
and `docs/TDD.md` for the target architecture.

[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-black)](https://nextjs.org/)
[![React 19](https://img.shields.io/badge/React-19-blue)](https://react.dev/)
[![Base Chain](https://img.shields.io/badge/Base-Mainnet-blue)](https://base.org/)

## What's here today

- **NFT-backed cards** — your VibeMarket NFT packs (Base mainnet) load as
  playable cards through the real content pipeline's one read path
  (`/api/collection`: Wield ownership + on-chain rarity/tokenURI
  verification, classified against the published card catalog); a wallet
  with fewer than 30 legal cards is topped up from a free starter set so
  everyone can build a legal deck. No wallet at all still works — a
  "play with starter deck" option needs no collection, and the deck
  builder (`/deck`) renders its starter group without one too.
- **Single-player only** — the opponent is a local AI (easy/normal/hard)
  running the same engine in the browser. No multiplayer, no matchmaking,
  no realtime sync.
- **Turn-based combat** — mana, minion attacks, hero damage, mulligan,
  keywords (Taunt/Charge/Divine Shield/Windfury) — runs on the pure
  `@gom/engine`/`@gom/ai` packages via `apps/web/lib/localMatch.ts`
  (`createLocalMatch`), not a React Context; see `docs/adr/001-pure-engine.md`
  and `docs/TDD.md` for the architecture. Single-player is the same engine
  running in the browser — practice only, not server-authoritative (that's
  the match server, Phase 4).
- **Wallet auth** — Privy, wallet-based, no passwords.
- **Leaderboard** — a public, read-only wins/losses/draws board
  (`/leaderboard`, `/api/leaderboard`) backed by a dedicated Supabase
  project. Results are written ONLY by the match server on a completed
  online match's `MatchEnded` (see "Local PVP (dev)" below and `STATE.md`'s
  "What Phase 6 changed") — there is no client-writable match-result
  endpoint; the previous one (`/api/matches`) is deleted.

## What's explicitly not here

No PUBLIC PVP (online PVP exists behind a dev flag only — see "Local PVP
(dev)" below; no Cloudflare deployment yet, though a connected wallet's own
collection can now be offered for the online seat too, not just the
starter set), no on-chain settlement or token rewards (the previous
SoulTokenV2
integration was deleted — see `docs/adr/006-no-token-economics-v1.md`), no
in-app pack opening (open packs on Vibe Market's own site — see
`docs/adr/004-wallet-collection-model.md`), no chat, no 3D card rendering
(Three.js here is only a decorative background). Claiming any of these would
be describing a feature that doesn't exist; don't.

## Repo layout (pnpm workspace)

```text
apps/
  web/      the Next.js game — solo match on the real engine (public), plus
            a dev-flagged online lobby + match screen (see "Local PVP
            (dev)" below) wired to apps/match over WebSocket
  match/    Cloudflare Worker + Durable Objects match server — real, fully
            tested, local-only (no Cloudflare account/deployment exists)
packages/
  engine/   pure rules engine — real (Phase 1)
  protocol/ zod wire schemas shared by apps/web and apps/match — real
            (Phase 4)
  content/  card schemas/registry/starter set/legacy-card adapter — a
            minimal slice (Phase 3); the full classifier/ingest pipeline is
            Phase 2
  ai/       AI opponent policy (easy/normal/hard) — real (Phase 1)
supabase/   database migrations
docs/       docs/TDD.md (architecture), docs/adr/ (decisions), STATE.md
```

`apps/web`, `apps/match`, `packages/engine`, `packages/protocol`, and
`packages/ai` all have real, tested code; `packages/content` has the
minimal slice Phase 3 needs, not yet the full classifier pipeline
(Phase 2). See `STATE.md` for the exact phase/stage breakdown.

## Quick start

Requires Node.js 22+ and pnpm 9 (`corepack enable && corepack prepare
pnpm@9 --activate`, or `npm i -g pnpm@9`).

```bash
git clone https://github.com/Bradymck/Game-Of-Memes.git
cd Game-Of-Memes
pnpm install
cp apps/web/.env.example apps/web/.env
# fill in the required keys — see apps/web/.env.example
pnpm --filter @gom/web dev
```

Visit `http://localhost:3000` to play.

### Environment

Copy `apps/web/.env.example` to `apps/web/.env` and fill in whichever
values the features you're touching actually need — see the file itself for
the full list, and do not commit a filled-in `.env`.

**Only `NEXT_PUBLIC_PRIVY_APP_ID` is required to build** (`pnpm --filter
@gom/web build`/`typecheck`/`test` all pass with nothing else set — every
Supabase/Wield/Alchemy client is constructed lazily, at the moment a route
handler that needs one is actually called, never at build/import time).
Everything else gates one specific runtime feature, not the app as a whole:

| Var | Gates | Missing means |
|---|---|---|
| `NEXT_PUBLIC_PRIVY_APP_ID` | Wallet auth (Privy) — the whole app | Required to build or run at all; must be exactly 25 chars |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `/api/leaderboard` (read-only, anon key — RLS protects everything else). Phase 6: the dedicated Game of Memes Supabase project, not the old shared one; there is no `SUPABASE_SERVICE_ROLE_KEY` in apps/web anymore — the match server (`apps/match`) holds the only service-role key, and the old client-writable `/api/matches` this used to gate is deleted (see `STATE.md`'s "What Phase 6 changed") | Leaderboard page shows an error; gameplay unaffected |
| `WIELD_API_KEY` | `/api/collection` (reading a wallet's NFT collection) | 500; "Play with my collection" fails, starter deck still works |
| `ALCHEMY_API_KEY` (server-only) | `/api/collection`'s on-chain `ownerOf`/`getTokenRarity`/`tokenURI` multicalls | Falls back to Base's public RPC (`mainnet.base.org`) — slower, still works |
| `PRIVY_SECRET_KEY` | Server-side Privy verification | Only needed once a server route verifies a Privy session token |

The starter-deck solo match — the one thing this repo's CI and the local
e2e suite's solo tests exercise — needs only `NEXT_PUBLIC_PRIVY_APP_ID`.
The online PVP e2e tests (below) additionally need the "Local PVP (dev)"
env vars, which Playwright's own config already sets for them.

## Local PVP (dev)

Two humans playing a full authoritative match through `apps/match`'s
Cloudflare Worker, behind a dev flag — this is Phase 4's Milestone B,
proven end-to-end by `apps/web/e2e/online-match.spec.ts` (two real
Playwright browser contexts, two dev guest identities, a full match to a
result, and a page-reload reconnect). Not deployed anywhere; not linked
from the production build unless you set the flag yourself. Each seat now
offers its own saved built deck or a fresh sample of the connected
wallet's real collection (falling back to the starter set for a wallet
with none, or none connected) — Phase 5 is the public rollout of this
same path, plus mulligan UX/timer polish and removing the dev flag.

### Run it by hand (two browser tabs)

```bash
# terminal 1 — the match server, no Cloudflare account needed
cd apps/match
IDENTITY_HMAC_SECRET=dev-identity-secret-change-me \
TICKET_HMAC_SECRET=dev-ticket-secret-change-me \
ALLOWED_ORIGINS=http://localhost:3000 \
pnpm dev   # wrangler dev, http://localhost:8787 by default

# terminal 2 — the game, with the PVP flag on
cd apps/web
NEXT_PUBLIC_PRIVY_APP_ID=<your Privy app id> \
NEXT_PUBLIC_PVP_DEV=true \
PVP_DEV_GUESTS=true \
NEXT_PUBLIC_MATCH_SERVER_URL=http://localhost:8787 \
LOBBY_IDENTITY_SECRET=dev-identity-secret-change-me \
pnpm dev
```

Two SEPARATE flags gate two SEPARATE things (a security fix, phase 4d —
see `STATE.md`'s "4d" section): `NEXT_PUBLIC_PVP_DEV` (public, build-time)
only controls whether the online lobby UI is shown at all;
`PVP_DEV_GUESTS` (server-only, never `NEXT_PUBLIC_`-prefixed) is what
actually lets `/api/lobby/identity` mint an unauthenticated guest
identity — a build that accidentally shipped `NEXT_PUBLIC_PVP_DEV=true`
to production can never mint a real guest identity from it alone; only a
server whose OWN env deliberately sets `PVP_DEV_GUESTS=true` can. (An
additional `NODE_ENV !== "production"` gate was investigated and dropped:
Next.js's CLI forces `NODE_ENV` to `"production"` for every `next build`/
`next start` and `"development"` for every `next dev`, regardless of any
value passed in — see `lib/identity/handleIdentityRequest.ts::
isDevGuestModeEnabled`'s doc comment for the full reasoning.)

`LOBBY_IDENTITY_SECRET` (apps/web) and `IDENTITY_HMAC_SECRET` (apps/match)
MUST be the exact same string — see `apps/match/README.md`'s "Identity
token contract for stage 4b". Open `http://localhost:3000`, click "Create
room" under "Play online (dev)", then open the printed share link
(`/play/online?room=CODE`) in a SECOND browser (or a private/incognito
window — the dev guest identity is a cookie, so two tabs in the same
normal window share one identity and can't occupy both seats).

### Run the automated two-player test

```bash
cd apps/web
NEXT_PUBLIC_PRIVY_APP_ID=<your Privy app id> pnpm test:e2e
```

`playwright.config.ts` starts BOTH servers itself for this (the production
Next.js build on port 3111, and `wrangler dev --local` on a dedicated test
port) with matching test-only secrets already wired up — no manual setup
needed beyond `NEXT_PUBLIC_PRIVY_APP_ID`.

Phase 6 live verification (real Supabase, optional): export
`SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` from Keychain before running
the command above and the match server started for you will actually
persist to the dedicated project instead of no-op'ing — see
`playwright.config.ts`'s `supabaseVars()` and `STATE.md`'s "Live
verification" section under "What Phase 6 changed".

### Env var names (real values live in Keychain/deployment config, never
this repo)

| Var | Where | Purpose |
|---|---|---|
| `NEXT_PUBLIC_PVP_DEV` | apps/web | Must be exactly `"true"` — gates the online lobby UI and the `/play/online` route's content ONLY, never the identity route's dev-guest minting decision (that's `PVP_DEV_GUESTS` below) |
| `PVP_DEV_GUESTS` | apps/web (server-only) | Must be exactly `"true"` — the ONLY thing that gates `/api/lobby/identity`'s dev-guest minting path. Never `NEXT_PUBLIC_`-prefixed |
| `NEXT_PUBLIC_MATCH_SERVER_URL` | apps/web | The Worker's base URL, e.g. `http://localhost:8787` |
| `LOBBY_IDENTITY_SECRET` | apps/web (server-only) | Must equal apps/match's `IDENTITY_HMAC_SECRET` |
| `IDENTITY_HMAC_SECRET` | apps/match | Verifies identity tokens apps/web mints |
| `TICKET_HMAC_SECRET` | apps/match | Signs/verifies single-use match tickets |
| `ALLOWED_ORIGINS` | apps/match | Comma-separated Origins allowed to hit `/lobby*` or open the match WebSocket |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | apps/match (optional, Phase 6) | The dedicated Supabase project; unset means match persistence no-ops gracefully |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | apps/web (Phase 6) | `/api/leaderboard`'s read-only anon client |

## Scripts (workspace root)

| Command | Description |
|---------|-------------|
| `pnpm -r typecheck` | Typecheck every package/app |
| `pnpm -r lint` | Lint every package/app |
| `pnpm -r test` | Run unit tests everywhere |
| `pnpm --filter @gom/web dev` | Start the game's dev server |
| `pnpm --filter @gom/web build` | Production build of the game |
| `pnpm --filter @gom/web test:e2e` | Playwright end-to-end tests |

## Web3 integration

Runs on Base mainnet. Card data comes from VibeMarket's Wield API; ownership
and rarity are verified on-chain (multicall `ownerOf` + `getTokenRarity`) —
see `docs/adr/003-onchain-rarity-source-of-truth.md`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

- [docs/TDD.md](docs/TDD.md) — target architecture and phased plan
- [docs/adr/](docs/adr/) — architecture decision records
- [STATE.md](STATE.md) — what's real vs. planned, updated every phase

## License

[MIT](LICENSE)
