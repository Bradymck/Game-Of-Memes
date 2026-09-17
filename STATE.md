# Game of Memes - State & Revival Plan
_Last updated: 2026-09-16 (Phase 0 complete)_

## Phase status

| Phase | What | Status |
|---|---|---|
| 0 | Repo restructure into pnpm monorepo, honest docs, CI, deletions | **Done** (this PR) |
| 1 | Pure engine + AI + headless sim | Pending |
| 2 | Content layer + classifier + one read path | Pending |
| 3 | Single-player on the engine, in-browser (Milestone A) | Pending |
| 4 | Protocol + match server + lobby + ticket auth (Milestone B) | Pending |
| 5 | Public PVP client (Milestone C) | Pending |
| 6 | Persistence + leaderboard (Milestone D) | Pending |
| 7 | Docs honest pass, responsive pass, backlog filed | Pending |

Full architecture and per-phase scope: [docs/TDD.md](docs/TDD.md). Decision
records: [docs/adr/](docs/adr/).

## What Phase 0 changed

- Repo restructured into a pnpm workspace: the Next.js app moved to
  `apps/web` unchanged in behavior; `packages/{engine,protocol,content,ai}`
  and `apps/match` scaffolded empty (no logic yet — that's Phases 1, 2, and 4).
- Deleted outright, not moved: the SoulTokenV2 token-economics integration
  (`lib/soulContract.ts`, `useSouls`, `soul-counter.tsx`, the game-over
  screen's on-chain win/loss recording), fake XMTP chat (`lib/xmtp.ts`,
  `game-chat.tsx`, `chat-menu.tsx` — it was `localStorage` only, never real),
  the orphaned `DraftOpeningFlow.tsx`/`packOpening.ts`/`meme-card.tsx` (zero
  importers), six dead exports in `lib/vibemarket.ts` and the now-unused
  `transferIndexer.ts`, all `@solana*` dependencies, `package-lock.json`
  (pnpm only now), and the stale root `ROADMAP.md`/`specs/ROADMAP.md`/Ralph
  PRD JSON files (replaced by `docs/TDD.md` and this file).
- **Deferred, not deleted:** the voice RPG (`lib/voice-game-engine.ts`,
  `lib/voice-auth.ts`, `lib/cdp-wallet.ts`, `app/api/voice/*` [6 routes],
  `community/aquaprime-fading/` [4 files], `@coinbase/cdp-sdk`) is removed
  from this repo's app code in this PR, but it is **not yet ported** to
  `AQUAPRIME_RPG` — the plan's precondition for deletion. Recovery point:
  every one of those paths is intact at commit `c030f05` (pre-Phase-0 tip
  of `main`) and in this branch's own history before the removal commit.
  Its Supabase migration (`20260306_voice_game_tables.sql`) is kept in
  history and superseded by a new forward migration
  (`20260916_drop_voice_game_tables.sql`) rather than deleted, so schema
  history stays reproducible. Do not consider the voice RPG gone until the
  AQUAPRIME_RPG port PR lands — until then this is a deferral, tracked here
  so the code isn't silently lost.
- CI added (`.github/workflows/ci.yml`): typecheck, lint, test, and a real
  `next build` on every PR and push to `main`.

Nothing in `apps/web`'s actual gameplay behavior changed — this phase is
structure and honesty, not features. See the Phase 0 PR's deleted-files list
for the exact diff.

## Current State (what apps/web does today)

**Works well (real, tested):**

| Area | File(s) | Notes |
|---|---|---|
| Turn-based mana/combat engine + 3-tier AI | `apps/web/lib/game-context.tsx`, `apps/web/lib/aiOpponent.ts` | Unit-tested (regression net is thinner than the test count suggests — see `docs/TDD.md`, Phase 1 note on the 48-case rewrite). Genuinely playable single-player. Still a React Context, not a portable engine — that's Phase 1. |
| On-chain pack opening (VRF) | `apps/web/hooks/usePythVRF.ts` | Ownership + entropy fee + two-phase reveal. Its output (`sessionStorage("draftedCards")`) is never read by the match — opening a pack in-app currently has no effect on gameplay. Slated for deletion in Phase 2 per `docs/adr/004-wallet-collection-model.md`. |
| Card data pipeline | `apps/web/app/api/cards/route.ts`, `apps/web/lib/vibemarket.ts` | Wield API -> on-chain multicall ownership/rarity -> on-chain `tokenURI()` -> stats. This is the read path gameplay actually uses. |
| Wallet auth | Privy | Base mainnet. No passwords, no OAuth. |
| Match history | `apps/web/app/api/matches/route.ts` | Best-effort POST from the game-over screen to Supabase. Unauthenticated and unvalidated — acceptable for now since nothing settles from it; retired in Phase 6 when the match server becomes the only writer. |

**Broken/misleading (not fixed in Phase 0 — documented so no one assumes otherwise):**

| Claim/Feature | Reality |
|---|---|
| Deck builder (`apps/web/app/deck/page.tsx`) | Selecting a deck has **zero effect** on the match. The `?deck=` param it builds is never read by `game-context.tsx`. |
| In-app pack opening | The VRF ceremony's output is never read by the match (see above). |

**Not started at all:**

- **Card type system** — every card is a flat `{attack,health,mana,rarity,ability?}`. No Creature/Spell/Artifact distinction. That's `packages/content`, Phase 2.
- **Multiplayer/PVP** — zero websockets, zero realtime, no matchmaking. Opponent is always local client-side AI. That's Phases 4-5.
- **Server-authoritative anything** — the engine isn't extracted yet (Phase 1), so there is no server-callable rules module to build authority on top of.

## VibeMarket Metadata Schema

Verified against the repo's own contracts (`apps/web/lib/vibemarket-contracts.ts`):

- On-chain `tokenURI()` always exposes six standard `trait_type` keys:
  `Rarity`, `Randomness`, `Status`, `Wear`, `Wear Value`, `Foil`.
- Custom creator-defined traits appear as extra attributes on some
  collections only: sparse (0 custom traits — Based Kids, UNALIKE FACES, The
  Cartel) vs. rich (1+ descriptive custom traits — y2kGames, Vibe Most
  Wanted, Rotten Riches).
- This is exactly the sparse/rich split `packages/content`'s classifier
  (`docs/TDD.md`, Phase 2) is designed against.

## Room-code model for PVP (source for Phase 4's Lobby DO)

An earlier sibling browser-fighter prototype's room-code lobby (create/join/poll over a small KV store) is the
reference for `apps/match`'s `Lobby` Durable Object: 6-char codes excluding
lookalike characters, occupancy-based slot assignment (the fixed version —
an older fork of that prototype has a buggy seat-assignment; do not copy from it), a
`waiting -> connected -> ready -> complete` state machine, and share-link
auto-join via `?room=`. What is **not** reused: that prototype's gameplay
sync, because there isn't any — each device runs its own local sim after
"ready" and races to `POST /complete` first, with no server verification of
the result. `docs/adr/002-durable-objects-match-server.md` and
`docs/adr/005-ticket-auth-at-edge.md` cover why the match server replaces
that instead of porting it.

## Open risks / unknowns (unchanged by Phase 0, tracked for later phases)

- Wield API rate limits and pagination (`/api/collection`'s `limit=200`
  today silently truncates) — Phase 2 scope.
- Whether any holder has a still-sealed pack with no Vibe Market access —
  not verified; relevant to how hard Phase 2's cutover can be.
- Match-result integrity for reconnects/dropped clients mid-match — new
  design work in Phase 4, not a port from anywhere.
- CI (`.github/workflows/ci.yml`) does not run `apps/web/e2e/` — it's
  excluded from `vitest.config.ts` and no Playwright job exists. This is a
  recorded gap, not a silent one: e2e stays manual (`pnpm --filter @gom/web
  exec playwright test`) until Phase 7's CI hardening pass adds it.
