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
  playable cards via an on-chain-verified read path (`/api/cards`).
- **Single-player only** — the opponent is a local AI using your own card
  pool. No multiplayer, no matchmaking, no realtime sync.
- **Turn-based combat** — mana, minion attacks, hero damage — implemented in
  `apps/web/lib/game-context.tsx`. This is a React Context today, not a
  server-callable engine; see `docs/adr/001-pure-engine.md` for why that's
  changing and `docs/TDD.md` for the plan.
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
  web/      the Next.js game — everything that runs today lives here
  match/    Cloudflare Worker + Durable Objects match server — scaffolded,
            no code yet (Phase 4 of docs/TDD.md)
packages/
  engine/   pure rules engine — scaffolded, empty (Phase 1)
  protocol/ zod wire schemas — scaffolded, empty (Phase 4)
  content/  card definitions/classifier/registry — scaffolded, empty (Phase 2)
  ai/       AI opponent policy — scaffolded, empty (Phase 1)
supabase/   database migrations
docs/       docs/TDD.md (architecture), docs/adr/ (decisions), STATE.md
```

`packages/*` and `apps/match` are intentionally empty right now — they exist
so the workspace and CI are shaped correctly ahead of the builds described in
`docs/TDD.md`. Only `apps/web` has real code today.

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

Copy `apps/web/.env.example` to `apps/web/.env` and fill in the required
values (Supabase, Privy, Wield/VibeMarket, Alchemy). See the file itself for
the full list — do not commit a filled-in `.env`.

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
