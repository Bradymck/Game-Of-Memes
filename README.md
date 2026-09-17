# Game of Memes

A solo, single-player Hearthstone-style card game on Base: your VibeMarket NFT
packs load as playable cards, and you play against an AI using a copy of your
own collection. There is no PVP, no on-chain settlement, and no token reward
yet — see `STATE.md` for exactly what runs today versus what's planned, and
`docs/TDD.md` for the target architecture.

[![MIT License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-black)](https://nextjs.org/)
[![React 19](https://img.shields.io/badge/React-19-blue)](https://react.dev/)
[![Base Chain](https://img.shields.io/badge/Base-Mainnet-blue)](https://base.org/)

## What's here today

- **NFT-backed cards** — your VibeMarket NFT packs (Base mainnet) load as
  playable cards via an on-chain-verified read path (`/api/cards`); a wallet
  with fewer than 30 legal cards is topped up from a free starter set so
  everyone can build a legal deck. No wallet at all still works — a
  "play with starter deck" option needs no collection.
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
- **Match history** — wins/losses/damage logged to Supabase, best-effort,
  optional (a failed write doesn't block play).

## What's explicitly not here

No PVP, no on-chain settlement or token rewards (the previous SoulTokenV2
integration was deleted — see `docs/adr/006-no-token-economics-v1.md`), no
in-app pack opening (open packs on Vibe Market's own site — see
`docs/adr/004-wallet-collection-model.md`), no chat, no 3D card rendering
(Three.js here is only a decorative background). Claiming any of these would
be describing a feature that doesn't exist; don't.

## Repo layout (pnpm workspace)

```text
apps/
  web/      the Next.js game — plays a full solo match on the real engine
  match/    Cloudflare Worker + Durable Objects match server — scaffolded,
            no code yet (Phase 4 of docs/TDD.md)
packages/
  engine/   pure rules engine — real (Phase 1)
  protocol/ zod wire schemas — scaffolded, empty (Phase 4)
  content/  card schemas/registry/starter set/legacy-card adapter — a
            minimal slice (Phase 3); the full classifier/ingest pipeline is
            Phase 2
  ai/       AI opponent policy (easy/normal/hard) — real (Phase 1)
supabase/   database migrations
docs/       docs/TDD.md (architecture), docs/adr/ (decisions), STATE.md
```

`apps/match` and `packages/protocol` are intentionally empty right now —
they exist so the workspace and CI are shaped correctly ahead of the builds
described in `docs/TDD.md`. `apps/web`, `packages/engine`, and
`packages/ai` have real code; `packages/content` has the minimal slice
Phase 3 needs, not yet the full classifier pipeline (Phase 2).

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
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | `/api/matches` (match history read/write) | Match history silently unavailable; solo play unaffected |
| `WIELD_API_KEY` | `/api/cards` (reading a wallet's NFT collection) | "Play with my collection" fails; starter deck still works |
| `PRIVY_SECRET_KEY` | Server-side Privy verification | Only needed once a server route verifies a Privy session token |
| `NEXT_PUBLIC_ALCHEMY_API_KEY` | Any Alchemy-backed RPC read | Falls back to whatever public RPC the code path uses instead |

The starter-deck solo match — the one thing this repo's CI and e2e suite
actually exercise — needs only `NEXT_PUBLIC_PRIVY_APP_ID`.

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
