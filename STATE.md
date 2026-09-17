# Game of Memes - State & Revival Plan
_Last updated: 2026-09-17 (Phase 3, stage 3a in progress)_

## Phase status

| Phase | What | Status |
|---|---|---|
| 0 | Repo restructure into pnpm monorepo, honest docs, CI, deletions | **Done** |
| 1 | Pure engine + AI + headless sim | **Done** (this PR) |
| 2 | Content layer + classifier + one read path | Pending |
| 3 | Single-player on the engine, in-browser (Milestone A) | **In progress** (stage 3a done: content minimal slice + local match runtime; stage 3b: UI rewire + deletions — pending) |
| 4 | Protocol + match server + lobby + ticket auth (Milestone B) | Pending |
| 5 | Public PVP client (Milestone C) | Pending |
| 6 | Persistence + leaderboard (Milestone D) | Pending |
| 7 | Docs honest pass, responsive pass, backlog filed | Pending |

Execution order is resequenced from the table's numbering (see
`docs/TDD.md`/the original plan's "Execution phases" section): Phase 3
(single-player on the engine, in-browser) runs before Phase 2 (the content
layer) — the engine and AI Phase 1 just finished are enough to ship a
solo-play vertical slice without a real content pipeline yet, using a small
adapter over the existing card read path. **Phase 3 is in progress**
(stage 3a: runtime + data plumbing, done — see "What Phase 3 changed"
below; stage 3b: UI rewire + deletions, pending), not Phase 2.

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
  from this repo's app code in this PR. Its port is tracked as the AquaPrime
  repo's PR #1534 — that PR exists; do not describe the port as unstarted or
  untracked. Recovery point: every one of those paths is intact at commit
  `c030f05` (pre-Phase-0 tip of `main`) and in this branch's own history
  before the removal commit. Its Supabase migration
  (`20260306_voice_game_tables.sql`) is kept in history and superseded by a
  new forward migration (`20260916_drop_voice_game_tables.sql`) rather than
  deleted, so schema history stays reproducible. Do not consider the voice
  RPG gone from the ecosystem until the AquaPrime repo's PR #1534 merges —
  until then this is a deferral, tracked here so the code isn't silently
  lost.
- CI added (`.github/workflows/ci.yml`): typecheck, lint, test, and a real
  `next build` on every PR and push to `main`.

Nothing in `apps/web`'s actual gameplay behavior changed — this phase is
structure and honesty, not features. See the Phase 0 PR's deleted-files list
for the exact diff.

## What Phase 1 changed

`packages/engine` and `packages/ai` are now real: a pure, zero-runtime-dep
rules engine (`createMatch`/`applyCommand`/`legalCommands`/`view`/
`projectEvents`/`isLegalFromView`/seeded RNG/canonical hashing/replay — see
`docs/TDD.md`'s engine section) and an AI policy package that plays over
`PlayerView` only, plus a headless AI-vs-AI simulation harness.

- `packages/ai`: `AIPolicy = (view, candidates, rng) => Command`;
  `buildCandidates(view)` builds every legal command from a `PlayerView`
  alone, each one proven legal via `isLegalFromView`; three difficulties
  (`easy`/`normal`/`hard`) port `apps/web/lib/aiOpponent.ts`'s heuristics
  faithfully (random-order 30%-skip / 90-10 face-trade; expensive-first /
  70-30; expensive-first / lethal-kill-priority / 50-50) plus shared simple
  rules for spells and artifacts (damage at the biggest enemy minion or
  face when lethal-relevant, buffs on the strongest own minion, heals on
  the hero below half health, artifacts whenever affordable). `getPolicy(
  difficulty)` returns a fresh instance per call.
- `packages/engine/src/view.ts`'s `CardInstanceView` gained `manaCost`,
  `type`, and `battlecryEffectKind` (stage 4 addition, additive/non-breaking
  — none of it is hidden information, all of it is already visible to a
  real player holding the card) so `packages/ai` can reason about hand
  cards without a copy of the content registry.
- `packages/engine/src/sim/invariants.ts`: the stage-3 property test's
  per-step invariant checks (mana/board/hand caps, exactly-one-zone + no
  vanish, hero health only via named events, `MatchEnded` iff a hero died
  or a concede happened, no hidden-info leak through `view`/
  `projectEvents`) extracted into one shared, pure implementation.
  `__tests__/invariants.property.test.ts` and the new sim harness both call
  it now — no more drift between "the property test's invariant" and "the
  sim's invariant". Fixed a real bug found while wiring this up:
  `nextInstanceSeq` is one counter shared across both players, so the old
  per-player `0..nextInstanceSeq` prediction for summoned-token ids
  fabricated ids that were never minted the moment BOTH players had
  summoned at least once in the same match; ids are now tracked empirically
  instead (an instance is "known" the moment it's actually observed
  somewhere).
- `packages/ai/sim/` (top-level, not part of the published library barrel
  — same treatment as `packages/engine/scripts/make-golden.ts`; moved here
  from `packages/engine/sim/` after Phase 1 review — that location gave
  `@gom/engine` a devDependency on `@gom/ai` just to run its own tests, a
  real cycle since `@gom/ai` already depends on `@gom/engine`): `fixtures/
  vanillaSet.ts` (41 plain-data `CardDefinition`s across Creature/Spell/
  Artifact and all five rarities, Taunt included — an early stand-in for
  `packages/content`'s eventual starter set); `deckSampler.ts` (seeded
  30-card decks, 2-copy cap, 1-copy cap for Legendary/Mythic); `aiVsAi.ts`
  (`runMatches({matches, seed, policyA, policyB, content, deckSampler?,
  ruleset?}) -> SimStats`, driving each match through the real
  `createMatch`/`buildCandidates`/`applyCommand` loop and `@gom/engine`'s
  own `checkStepInvariants`); `cli.ts` (the one file allowed Node APIs —
  excluded from `tsconfig.json`'s `include`, same as `make-golden.ts`).
  `packages/engine/src/sim/{invariants,replay}.ts` stay in the engine —
  pure, platform-free, and needed by the engine's own test suite.
- Sim CLI: `pnpm --filter @gom/ai sim -- --matches N --seed S --a
  easy|normal|hard --b easy|normal|hard` (root `pnpm sim` forwards to it),
  prints one `SimStats` JSON line (pnpm's own `> script name` banner lines
  print before it unless you pass `--silent`/`-s`).
- A second adversarial review found 5 more residual findings, all fixed in
  this PR, each with a regression test: (A) `sim/invariants.ts`'s
  hidden-definitionId leak check was a tautology — it built its "already
  public" exclusion set from the AFTER state's own opponent board/
  graveyard/artifact, the exact same zones the check compares against, so
  a leaked definitionId always excluded itself before the comparison ever
  ran; fixed to build that set from the BEFORE state's public zones
  instead. (B) `rules/mulligan.ts` called `fisherYates` twice
  unconditionally, so even a keep-everything mulligan (nothing to redraw,
  nothing to shuffle back in) silently advanced `rngCursor` — now skipped
  entirely when there's nothing to redraw. This RNG-cursor shift, not any
  rules change, is why the 5 golden replay fixtures and the AI sim's
  committed determinism hash (`packages/ai/__tests__/sim.test.ts`'s
  `EXPECTED_STATS_HASH`) both had to be regenerated via
  `pnpm --filter @gom/engine golden:make` and a one-off `runMatches` call
  — every downstream shuffle/draw in every fixture shifted by however many
  keep-all mulligans happened before it. (C) `rules/predicates.ts`'s
  `checkAttack` never re-checked `isEffectivelyDead` on a minion target,
  unlike `getLegalAttackTargets` — the one-step window between an aura
  source leaving and the next sweep physically removing the corpse let a
  directly-issued `Attack` target a minion no client would ever have
  offered; now rejected with `INVALID_TARGET`. (D) `engine.ts`'s PlayCard
  case ran its post-play sweep/deathrattle/hero-death sequence
  unconditionally; now guarded by the same `phase !== "gameOver"` check
  Attack/EndTurn already use, so nothing runs after a battlecry has
  already ended the match. (E) Added PlayCard sweep regression coverage
  for a Creature battlecry and a Spell battlecry that each kill an aura
  source, alongside the existing Artifact case.
- Test counts (after the fixes above): **196 engine tests** (up from 180:
  +1 keep-all-mulligan RNG-cursor test, +1 checkAttack/
  getLegalAttackTargets agreement test, +2 hidden-definitionId leak
  tests, +3 PlayCard-sweep/gameOver-guard tests for Creature/Spell/
  battlecry-ends-match), **20 AI tests** (unchanged — the mulligan RNG
  fix required regenerating `EXPECTED_STATS_HASH`, not adding cases).
  Both `packages/engine` and `packages/ai` are lint-gated (`pnpm -r lint`
  runs `eslint .` in each with zero warnings; `packages/content` and
  `packages/protocol` have no lint config yet since they have no real
  code).
- 1000-match verification (`pnpm --silent --filter @gom/ai sim --
  --matches 1000 --seed 42 --a hard --b normal`, `DEFAULT_RULESET`,
  `packages/ai/sim/fixtures/vanillaSet.ts` content — re-run after the
  fixes above, numbers below supersede every earlier Phase 1 run): 475
  wins for hard, 525 for normal, 0 draws, avg 21.838 turns/match, avg
  69.752 commands/match, 167 max commands in any one match (well under
  the 300 hard cap), **0 invariant violations**. Run twice with the same
  seed: byte-identical JSON output (empty diff).

## What Phase 3 changed (stage 3a — runtime + data plumbing, in progress)

Stage 3a is deliberately backend-only: no `apps/web` component, page, or
`lib/game-context.tsx` changes, nothing deleted. Stage 3b (UI rewire +
deletions, per this phase's original scope) is still pending.

- `packages/content` minimal slice: `schema.ts` (zod, each schema typed
  directly against `@gom/engine`'s own `CardDefinition`/`EffectPrimitive`/
  etc. unions, so a schema/engine drift is a compile error, not a silent
  gap); `registry.ts` (`createRegistry`); `starter.ts` (`STARTER_SET` — the
  41 definitions relocated from `packages/ai/sim/fixtures/vanillaSet.ts`,
  content owns card data now, human-readable names, `metadata.image` ->
  the existing `apps/web/public/placeholder.svg`; `packages/ai` keeps a
  thin re-export so its sim/tests are unaffected); `adapters/
  legacyCards.ts` (`adaptLegacyCards` — maps today's `GET /api/cards`
  shape into `legacy/<contract>-<tokenId>`-keyed vanilla Creature
  definitions + `CardInstance`s carrying each NFT's own on-chain art);
  `validateDeck.ts` (exact deck size, 2-copy/1-legendary-or-mythic cap,
  `legacy/`-prefixed ids exempt since each is already a scarce real NFT).
  31 new tests.
- `apps/web/lib/localMatch.ts`: `createLocalMatch()` — single-player is
  the same engine running in the browser (`packages/ai` policy through
  the same `applyCommand`, per the plan's client contract). Holds the one
  authoritative `MatchState`; the human acts via `submit()`, the AI acts
  automatically whenever it's the AI's turn (its own mulligan, going
  first, or right after the human's `EndTurn`), one `applyCommand` per AI
  decision so a future UI can animate each one. `subscribe()` replays the
  full event log to a new listener before going live, so a late
  subscriber never misses match start or an AI's opening turn. Seed comes
  from `crypto.getRandomValues()` unless supplied; `seed` +
  `replayLog()` reproduce a match bit-for-bit.
- `apps/web/lib/decks.ts`: `getStarterDeck()` (seeded legal deck from
  `STARTER_SET`, for a zero-collection wallet or the AI seat);
  `buildLegacyDeck()` (adapts `GET /api/cards` via the content package's
  legacy adapter, tops a short collection up with a varied,
  cap-respecting slice of the starter set instead of the old
  single-card-to-25 padding, reports what it did).
- 13 new `apps/web` tests (localMatch: full match to completion vs hard
  AI, ordered event delivery, illegal-command rejection, deterministic
  replay, seed generation, debug flag; decks: starter/legacy/truncation/
  custom-ruleset). Whole-monorepo gates green: engine 196, ai 20, content
  31, web 98 (85 existing + 13 new).
- **Not done yet (stage 3b):** UI still renders from `lib/game-context.tsx`
  (untouched); `lib/aiOpponent.ts`, old tests, and the 25-card padding /
  `sessionStorage("draftedCards")` path are all still live and still what
  actually plays today (see "Current State" below) — nothing wires
  `localMatch.ts`/`decks.ts` into a component yet.

## Current State (what apps/web does today)

**Works well (real, tested):**

| Area | File(s) | Notes |
|---|---|---|
| Turn-based mana/combat engine + 3-tier AI | `apps/web/lib/game-context.tsx`, `apps/web/lib/aiOpponent.ts` | Unit-tested (regression net is thinner than the test count suggests — see `docs/TDD.md`, Phase 1 note on the 48-case rewrite). Genuinely playable single-player. A portable engine now exists (`packages/engine`, `packages/ai` — Phase 1, done), but `apps/web` doesn't run on it yet; this React Context is still what actually plays today until Phase 3 wires the UI to the real engine and deletes it. |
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
- **Server-authoritative anything** — the engine is extracted now (`packages/engine`, Phase 1, done), but nothing calls it yet: `apps/web` still plays through `game-context.tsx`, and there is no match server (`apps/match`) to hold authority. That's Phase 3 (wire the UI to the real engine) and Phase 4 (the match server).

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
