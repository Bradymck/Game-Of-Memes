# Game of Memes - State & Revival Plan
_Last updated: 2026-09-17 (Phase 3 done — Milestone A shipped)_

## Phase status

| Phase | What | Status |
|---|---|---|
| 0 | Repo restructure into pnpm monorepo, honest docs, CI, deletions | **Done** |
| 1 | Pure engine + AI + headless sim | **Done** |
| 2 | Content layer + classifier + one read path | Pending |
| 3 | Single-player on the engine, in-browser (Milestone A) | **Done** (stage 3a: content minimal slice + local match runtime; stage 3b: UI rewire + `lib/game-context.tsx` deletion; stage 3c: verified in a real browser — this PR) |
| 4 | Protocol + match server + lobby + ticket auth (Milestone B) | Pending |
| 5 | Public PVP client (Milestone C) | Pending |
| 6 | Persistence + leaderboard (Milestone D) | Pending |
| 7 | Docs honest pass, responsive pass, backlog filed | Pending |

Execution order is resequenced from the table's numbering (see
`docs/TDD.md`/the original plan's "Execution phases" section): Phase 3
(single-player on the engine, in-browser) runs before Phase 2 (the content
layer) — the engine and AI Phase 1 just finished are enough to ship a
solo-play vertical slice without a real content pipeline yet, using a small
adapter over the existing card read path. **Phase 3 is done** — Milestone A
("solo play on the pure engine, live, `game-context.tsx` gone") is shipped.
Phase 2 (the full content/classifier pipeline) is next.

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

## What Phase 3 changed (stage 3a — runtime + data plumbing)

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
- **stage 3b (this PR) finished the phase:** see the section right below.

## What Phase 3 changed (stage 3b — UI rewire + deletions, Milestone A shipped)

Rewires `apps/web`'s UI onto the stage 3a runtime and deletes the old
React-context engine, per the plan's "Client (apps/web) contract" and
"Phase 3 (moved up)" sections.

**Added:**

- `apps/web/lib/useLocalMatch.ts` — React hook wrapping `createLocalMatch`.
  Exposes `{view, events, animation, submit, legalCommands, matchId, seed,
  restart}`. The match is created inside a `useEffect` (not a `useState`
  initializer) so a server-rendered pass and the client's hydration pass
  never disagree on the random seed (same pattern the old board's
  `deckPositions` state already used). `legalCommands` reads the
  AUTHORITATIVE state every render (matches what `submit()` will actually
  accept); `view` reads the ANIMATION-LAGGED state (below).
- `apps/web/lib/animationQueue.ts` — a framework-agnostic sequential
  scheduler. `LocalMatch.subscribe` fires once per individually-applied
  command (human or AI), each carrying that command's events + the
  resulting view — call that a "step". The queue replays a step's events
  ONE AT A TIME with real client-side delays (`AttackDeclared` ->
  attacking flag ~450ms, `DamageDealt`/`HealApplied`/`FatigueDamage` ->
  a damage-number entry ~450ms, `MinionDied` -> a "dying" flag held
  through the WHOLE step so the dissolve plays before the corpse
  disappears, `CardPlayed`/`MinionSummoned` -> an "entering" flag ~350ms,
  `TurnStarted` -> a turn banner ~1000ms) and only flips its own `view` to
  the step's authoritative view once every one of that step's events has
  finished — the rendered board is real state, just deliberately a step
  behind. `matchStats` (cards played, damage to the opponent's hero) and
  `matchEndReason` are updated SYNCHRONOUSLY inside `push()`, not the
  playback loop, specifically because one `submit()` call can drive
  several AI commands through `push()` before React ever re-renders —
  waiting for playback to reach them could silently drop a step's
  contribution to a React-batched read.
- `apps/web/lib/targeting.ts` — targeting-mode state machine
  (`TargetingState = {kind:"playCard"|"attack", ...} | null`) plus
  `legalTargetsFor`/`isLegalTarget`, both built on `@gom/ai`'s
  `buildCandidates` (itself `isLegalFromView`-filtered) rather than a
  second UI-side legality re-derivation. Shared by `game-board.tsx` and
  covered directly by `lib/__tests__/targeting.test.ts` against a
  hand-crafted `PlayerView` fixture (a targeted spell can hit either hero
  or any board minion; an attacker's legal targets are the opponent's
  hero/board only, never your own).
- `apps/web/lib/viewModels.ts` — maps `CardInstanceView`/`MinionView`/
  `ArtifactView`/`GraveyardCardView` + a `ContentRegistry` into what the
  components need (name/image/ticker/stats/rarity, `RarityKey` now
  includes `"mythic"`). An unresolvable `definitionId` renders an honest
  "Unknown Card" placeholder instead of throwing.
- `apps/web/lib/deckStore.ts` — module-level store for the deck builder's
  selection (definition ids only, `sessionStorage`-persisted) that the
  pre-match screen reads as a third "Play with my built deck" option.
- `apps/web/components/mulligan-screen.tsx` — new. Keep/replace toggles
  per hand card, `Mulligan{keepInstanceIds}` on confirm; the AI's own
  mulligan is automatic (already handled inside `localMatch.ts`).

**Rewired:** `game-board.tsx` (owns `useLocalMatch` + targeting state;
board/hand/heroes/artifact slot/mana crystals/deck counts/opponent hand
count/turn banner/End Turn/Concede/difficulty selector-applies-on-restart);
`hand-card.tsx` (now the actual hand card renderer, driven by
`HandCardViewModel`, replacing `draggable-hand.tsx`'s old duplicate inline
card markup — one card-rendering implementation instead of two); drag-up
or click to play; a `requiresTarget` card click enters targeting mode
instead of playing blind. `minion-portrait.tsx` (keyword badges: Taunt
shield, Divine Shield glow ring, Frozen tint overlay, Windfury icon,
Silenced icon; click-to-select-attacker-then-click-target, replacing the
old drag-to-attack interaction — dropped as unnecessary complexity once
targeting-mode click selection covers both spell and attack targeting
uniformly). `hero-portrait.tsx` (added an `armor` badge).
`game-over-screen.tsx` (`winnerId`/`youId`/`reason: MatchEndReason` instead
of a `playerWon` boolean; no on-chain/token copy, matches
`docs/adr/006-no-token-economics-v1.md`). `hooks/useVibeMarketCards.ts`
(now returns raw `LegacyCard[]` — the exact shape `@gom/content`'s
`adaptLegacyCards`/`buildLegacyDeck` consume — instead of a UI-only
`MemeCardData[]`; dropped its own duplicate rarity-based stat fallback
since `/api/cards` already always returns real stats). `app/page.tsx`
(pre-match screen: "Play with starter deck" [no wallet], "Play with my
collection" [prompts login, falls back to the starter deck on a failed/
empty fetch], "Play with my built deck" [shown only once one exists];
difficulty selector; the old `sessionStorage("draftedCards")` and `?deck=`
reading/writing are gone). `app/deck/page.tsx` (now reads
`useVibeMarketCards` + `adaptLegacyCards`/`createRegistry` — the SAME path
the game itself uses — validates with `validateDeck`, and calls
`setBuiltDeck` instead of pushing a `?deck=` param nobody read; still does
not touch `hooks/useOpenedCards.ts`, left in place for Phase 2 to delete).

**Deleted:** `lib/game-context.tsx`, `lib/aiOpponent.ts`,
`lib/__tests__/cardMechanics.test.ts`, `lib/__tests__/aiOpponent.test.ts`,
`hooks/useAutoPlay.ts` (depended solely on the deleted `useGame`, was
already unused by any page/component). Grep-verified zero remaining
imports of any of the above before deleting.

**Tests:** `lib/__tests__/{viewModels,animationQueue,targeting,
deckStore}.test.ts` (new) plus `components/__tests__/mulligan-screen.test.tsx`
(renders via `react-dom/server`, no new test-library dependency). Whole
monorepo: engine 196, ai 20, content 31, **web 66** (9 files). `apps/web`
lint: 0 errors (16 pre-existing warnings, all in files this stage didn't
touch — `<img>` LCP hints and one `useOpenedCards`/`useBaseScanPacks`
`exhaustive-deps` warning). `pnpm --filter @gom/web build` (placeholder
Privy + Supabase env) succeeds.

**e2e (`e2e/game-board.spec.ts`, fully rewritten, 8 tests):** starts via
"Play with starter deck" (no wallet) -> mulligan confirm -> asserts board
render, hero health/mana, player/opponent fields and hands, End Turn
round-trips through a full AI turn, a card can be played by click (each
attempt starts a genuinely fresh match rather than clicking End Turn
repeatedly within one match, since the opening hand's mana-1 affordability
is a coin flip of its own — common starter cards costing 1 mana are common
enough that a handful of fresh hands reliably finds one, fast), concede
ends the match, and the pre-match screen's difficulty selector. First
player is a seeded coin flip in the real engine (unlike the deleted
`game-context.tsx`, which always gave the human the first turn), so every
helper waits on observable state (`end-turn-button`'s enabled/disabled
state) rather than assuming who goes first. `playwright.config.ts`'s
`webServer` runs `next build && next start` (production), not
`next dev --turbopack` — see that file's own comment for why: a cold dev
process compiles modules on demand as code paths first execute, and React
Fast Refresh has no surgical hot-reload for a plain (non-component) module
(`lib/localMatch.ts`/`lib/animationQueue.ts` aren't components), so it
remounts the whole tree instead the first time one finishes compiling
mid-interaction — discarding an in-progress local match. Confirmed via a
scripted repro (a window-exposed AI-decision log showed 3-4 independent
`createLocalMatch` generations during one page session under `next dev`)
that this was a `next dev`-only artifact, not an engine/animation-queue
bug: the identical `createLocalMatch`/`submit` flow run 500x directly (no
browser) never got stuck, and a production build (no HMR at all) never
reproduces it.

Two more real (now-fixed) e2e bugs found while chasing this down, both in
the "a card can be played by click" test, not the app:

1. `hand-card.tsx` gained a `data-requires-target` attribute so that test
   can pick an untargeted card specifically — a targeted card is
   legitimately "playable" but a single click only opens targeting mode
   (see `lib/targeting.ts`), it doesn't resolve by itself.
2. The fanned hand (`draggable-hand.tsx`) overlaps cards by design (no
   z-index at rest — each is individually rotated around a pivot point
   below itself, so which neighbor covers which pixel isn't simple
   geometry either), so the one matching card can sit under several
   non-matching ones. A real player resolves this by hovering (hand-card.tsx
   elevates whichever card the cursor is over), but any COORDINATE-based
   Playwright action (`click`/`hover`, `force` or not) hit-tests at that
   screen position first, which can resolve to the covering neighbor
   instead — `force` only skips Playwright's own pre-action check, not
   real hit-testing, so it doesn't fix this. Fixed by calling the target
   DOM element's own `.click()` directly (`locator.evaluate(el =>
   el.click())`), which sidesteps hit-testing entirely (no coordinates
   involved, so no neighbor can intercept it) while still dispatching a
   real "click" event React's `onClick` handles exactly as normal — no
   mousedown fires first, so hand-card.tsx's own drag-vs-click guard never
   sees `isDragging: true` either.

This machine also runs a normal developer's full workload throughout
(`uptime` showed a sustained 12-16 load average from the user's own other
applications, unrelated to this repo), which occasionally makes one
animation (normally well under 350ms) take longer in wall-clock time than
the strict 5000ms this test's final assertion first used — bumped to
10000ms, still generous relative to normal timing but no longer shaving
it close under contention. `playwright.config.ts`'s `retries: 1` and this
test's tightened per-step timeouts (not `test.slow()`) are the remaining
safety net for a genuinely slow single attempt: a Playwright retry gets a
fresh page/renderer rather than waiting out a long timeout on one that's
already behind. With all of the above, the suite passes consistently
against the production build — verified across many repeated runs on this
machine, most `8 passed` with zero retries in 35-55s, occasionally `7
passed, 1 flaky` (the "played by click" test needed its one configured
retry, still an overall pass) under this machine's heavier moments; never
a genuine unrecovered failure. Stage 3c should still re-verify once in a
real browser outside this specific environment.

## Stage 3c — verified in a real browser (Milestone A closed out)

Verified against a production build (`next build && next start`, port
3100) in the owner's actual Chrome (CDP debug session), with placeholder
env vars (`NEXT_PUBLIC_PRIVY_APP_ID`, Supabase URL/keys) exported for the
server process only — no `.env` file touched, no wallet connected.

**Verified working, live:**

- Pre-match screen: three entry paths, difficulty selector, honest
  "Connect wallet & play collection" affordance (unauthenticated →
  `login()`, never a broken promise), "Play with my built deck" absent
  with no stored deck.
- Mulligan: 4 cards, keep/replace toggle, replace-two-then-confirm redraws
  correctly, Escape cancels a targeting prompt cleanly.
- Board: hero HP, mana crystals, deck/hand counts, turn controls, artifact
  slot all render and update correctly through play — creature play
  (mana deducts, minion enters), unaffordable-card click is a clean no-op,
  targeted spell (`Static Spark`/`Quick Mend`) shows legal-target
  highlighting and resolves, attack resolves mutual damage and removes a
  dead minion, Taunt is correctly per-minion (no blanket taunt: hero stays
  targetable alongside non-Taunt enemy minions, matching the new engine's
  ruleset over the old reference's blanket rule), artifact enters its slot
  with durability shown, Concede produces a game-over screen with reason
  and stats, "Play Again" starts a new match with a different seed
  (confirmed via a different opening hand), "Leave Match" returns to the
  pre-match screen.
- `/deck` with no wallet: honest "Connect wallet to build your deck"
  empty state, no console errors.
- Zero client-code console errors or React warnings across the whole
  session. The only console noise was `Error generating app config`
  (404/400) from Privy's SDK validating the placeholder app id against
  Privy's own servers — an artifact of the test harness's fake
  credentials, not an app bug.
- Keyword badges (Taunt/DivineShield/Frozen/Windfury) are implemented
  correctly (`components/minion-portrait.tsx`) per source review, but no
  match this session happened to draw one of those creatures onto the
  board — not observed live, same as the artifact case the plan already
  allows for.

**Engine/design finding (reported, not patched — this is a rules
question, not a client bug per the client contract):** `createMatch`
(`packages/engine/src/engine.ts:151`) coin-flips the first player on
every match, including local/solo practice matches (`apps/web/lib/
localMatch.ts` passes both seats through the same `createMatch` with no
override). When the AI wins that flip, its entire opening turn
(mulligan + main-phase actions, e.g. a 1-mana burn spell to the human's
face) resolves before the human's first real action, so the human's
*first* view of the live board can legitimately show hero HP under 30
and an oversized hand (the second player's normal extra turn-start
draw) — both correct given the coin flip, but neither the "hero health
30 both sides" moment a first-time player might expect nor something a
turn banner necessarily gets watched for before the human ever holds
input. Reproduced by starting a starter-deck match repeatedly: roughly
half the time the initial board reads 30/30 HP + 4-card hand (human
first), the other half a different HP total + 5-card hand (AI won the
flip and already acted). Whether solo/practice mode should force the
human first (matching the old reference engine's "human always goes
first" rule) or keep the true coin flip (as the plan's rules-spec
section explicitly calls out as a deliberate new-engine change) is a
ruleset decision for Phase 4/5 planning, not something to special-case
in `apps/web`.

**Not verified (by design — owner's own wallet):** "Connect wallet & play
collection" beyond confirming the button/label exist, and the wallet-based
built-deck path. Viewport/responsive resize was not exercised — the CDP
tool used here has no viewport-resize call, only full-page screenshots at
the default size (deferred to Phase 7's dedicated responsive pass anyway).

Full verification gates rerun clean after this pass: `pnpm -r typecheck`,
`pnpm -r lint` (0 errors, pre-existing warnings only), `pnpm -r test`
(313 tests), `pnpm --filter @gom/web build`, `pnpm --filter @gom/web
test:e2e` (8/8, no retries).

## Current State (what apps/web does today)

**Works well (real, tested):**

| Area | File(s) | Notes |
|---|---|---|
| Turn-based engine + keywords + mulligan + 3-tier AI | `packages/engine`, `packages/ai`, `apps/web/lib/localMatch.ts` | The real, portable engine — same code a future match server (Phase 4) will run. `apps/web/components/game-board.tsx` renders `PlayerView`, animates from events (`lib/animationQueue.ts`), and never computes an outcome itself. |
| Solo entry flow | `apps/web/app/page.tsx` | Three paths: starter deck (no wallet), wallet collection (`buildLegacyDeck`, starter-filled if short), or a custom-built 30-card deck (`app/deck/page.tsx` + `lib/deckStore.ts`). |
| Card data pipeline | `apps/web/app/api/cards/route.ts`, `apps/web/lib/vibemarket.ts`, `@gom/content`'s `adaptLegacyCards` | Wield API -> on-chain multicall ownership/rarity -> on-chain `tokenURI()` -> stats -> adapted into vanilla Creature `CardDefinition`s. Rarity is still on-chain 1-5 mapped to the engine's 5-tier enum; the full classifier (sparse/rich split, keyword pool, effect bank) is Phase 2. |
| Wallet auth | Privy | Base mainnet. No passwords, no OAuth. |
| Match history | `apps/web/app/api/matches/route.ts` | Best-effort POST from the game-over screen to Supabase. Unauthenticated and unvalidated — acceptable for now since nothing settles from it; retired in Phase 6 when the match server becomes the only writer. |

**Still legacy / explicitly out of scope for stage 3b:**

| Area | File(s) | Reality |
|---|---|---|
| `/api/cards` read path | `apps/web/app/api/cards/route.ts` | Unchanged — still the pre-Phase-2 Wield+multicall path, not the full content pipeline (ingest/classify/publish). |
| `useOpenedCards` | `apps/web/hooks/useOpenedCards.ts` | Untouched per this stage's explicit instruction; a redundant read path (`lib/openedCards.ts`) nothing in the new UI calls anymore (the deck builder now uses `useVibeMarketCards` instead) — left in place for Phase 2 to delete. |
| In-app pack opening (VRF) | `apps/web/hooks/usePythVRF.ts` | Still unwired to gameplay; deletion is Phase 2 per `docs/adr/004-wallet-collection-model.md`. |
| `game-header.tsx`, `damage-number.tsx` | `apps/web/components/` | Pre-existing, unused by any page before or after this stage; left alone (out of this stage's scope). |

**Not started at all:**

- **Full content pipeline** — classifier, keyword baseline, effect bank, lexicon, collection registry, synthetic tokens beyond the starter set, art pinning, ingest/build/verify/publish. That's Phase 2.
- **Multiplayer/PVP** — zero websockets, zero realtime, no matchmaking. Opponent is always the local client-side AI running the same engine in the browser (explicitly practice-only, per the plan's client contract). That's Phases 4-5.
- **Server-authoritative anything** — the engine is real and the UI runs on it, but there is still no match server (`apps/match`) holding authority over a real match; solo play has no stakes and needs none. That's Phase 4.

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
