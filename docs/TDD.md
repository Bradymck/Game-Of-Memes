# Game of Memes — Technical Design Document

Status: Phase 0 complete (repo restructure). Phases 1-7 pending. See `STATE.md` for
what currently runs versus what this document describes as the target.

## Overview

Game of Memes is a Hearthstone-style card game where VibeMarket NFTs (on Base) are
the cards. Today, single-player only: the AI opponent uses a copy of the player's
own collection. The rules engine is currently closures inside a React Context
(`apps/web/lib/game-context.tsx`) — not server-callable, not unit-testable in
isolation, not portable to a match server. This document describes the target
architecture that fixes that, and the phased plan to get there without a big-bang
rewrite.

The full context, diagnosis, and decision log live in the planning doc this was
extracted from (not checked into this repo). The short version: presentation-first
development produced client-trusted outcomes, dead features that write to nothing,
and no regression net. The fix is simulation-first: a pure engine, server authority
for anything with stakes, and cards as versioned content instead of code.

## Architecture summary

```text
game-of-memes/
  pnpm-workspace.yaml  package.json  tsconfig.base.json
  packages/
    engine/     pure TS rules: state, commands -> events, view(), projectEvents()   (deps: none)
    protocol/   zod schemas: Command, Event, PlayerView, WS envelope               (deps: zod)
    content/    CardDefinition/CardInstance schemas, classifier, registry, decks
    ai/         AIPolicy(view, legalCommands, rng) -> Command[]
  apps/
    web/        Next.js — renders PlayerView, animates events, lobby UI, read APIs
    match/      Cloudflare Worker + Durable Objects match server (Phase 4+)
  supabase/     migrations (matches, match_events, content_versions, balance_flags)
  docs/         this file, adr/, STATE.md
```

Dependency direction is strict: `content -> engine -> protocol`. `apps/*` depend on
packages; packages never import from apps. The engine has zero platform
dependencies — no React, no DOM, no Node built-ins, no `fetch`, no wall-clock reads.

Today (post Phase 0): `packages/*` are empty scaffolds (one exported constant each)
so the workspace typechecks. `apps/web` is the entire game, moved as-is out of the
repo root. `apps/match` is a placeholder with no code.

## Vertical slices

**v0 (Milestone B, proves the architecture):** two browsers, dev-flag gated, vanilla
cards adapted from the current read path, room code -> `MatchRoom` Durable Object ->
ticket auth -> one full authoritative match with reconnect -> result stored in the
DO. No content rewrite, no on-chain, no leaderboard.

**v1 (Milestone C+D, public):** connect wallet -> `/api/collection` (Creature/Spell/
Artifact + starter set) -> 30-card validated deck -> room code -> authoritative
match with mulligan, timers, reconnect -> result + event log in Supabase -> simple
win/loss leaderboard.

## Explicitly out of v1

Any token or on-chain settlement (SoulTokenV2 deleted in Phase 0), stake-to-play,
nerf voting, the voice RPG, 3D combat, in-app chat, in-app pack opening (players
open packs on Vibe Market's own site), Rush/Lifesteal/Poisonous, weapons, secrets,
spectating, quick-match queue, mobile-first layout.

## Engine contract (`packages/engine`, Phase 1)

One authority function: `applyCommand(state, command, ctx) -> {ok, state, events} |
{ok:false, error}`. `legalCommands(state, playerId)` runs server-side;
`isLegalFromView(view, command)` shares the same predicates for the visible subset
of rules the client uses for affordances. Hidden-info-dependent outcomes (draws,
random targets) are never predicted client-side.

- **Commands:** `Mulligan | PlayCard{target?, boardIndex?} | Attack{attacker,
  target} | EndTurn | Concede`.
- **Events (the only thing the UI animates):** `MatchStarted, TurnStarted,
  CardDrawn, FatigueDamage, CardPlayed, MinionSummoned, AttackDeclared,
  DamageDealt, HealApplied, MinionDied, DeathrattleTriggered, BuffApplied,
  KeywordGranted, Silenced, Frozen, MatchEnded{reason}`.
- **Hidden info, two projections:** `view(state, playerId)` (opponent gets
  `handCount`/`deckCount` only — never a seed, never `rngCursor`) and
  `projectEvents(events, playerId)` (an opponent's `CardDrawn` becomes
  `{type:"CardDrawn", playerId, hidden:true}`, no instance/definition id).
- **State model:** `MatchState{ruleset, contentVersion, seed, rngCursor, phase,
  turnNumber, activePlayerId, players, winnerId}`; `PlayerState{heroHealth,
  heroArmor, mana, maxMana, zones{deck,hand,board,graveyard,secret},
  fatigueCounter}`; `CardInstance{definitionId, baseAttack, baseHealth,
  damageTaken, buffs, keywords, attacksRemaining, divineShieldActive, frozen,
  silenced}`. Health is always `max - damageTaken`. Auras are recomputed by
  `getEffectiveStats()`, never stored. A death sweep runs after every mutation.
  No wall-clock anywhere.
- **RNG:** mulberry32 seeded from a server-issued seed, drawn only inside
  `applyCommand`; Fisher-Yates shuffle. Golden hashes use a canonical
  key-sorted serializer. Replay = `commands.reduce(applyCommand, createMatch(...))`.
- **Rules ported from the current context** (see `lib/game-context.tsx` in
  `apps/web` for the reference implementation, deleted once the engine replaces
  it in Phase 3): hero HP 30, starting hand 4, starting mana 1, max mana 10 (+1/
  round), draw 1/turn, board cap 7, win at hero HP <= 0. New in the engine and
  not in the current context: seeded coin-flip first player, real fatigue,
  hand cap 10, Taunt as a per-minion keyword instead of a blanket rule, a
  mulligan phase.
- **Effect system v1:** primitives `dealDamage, heal, buff, draw, summon,
  destroy, silence, freeze, grantKeyword, sequence`; selectors `self, chosen,
  allMinions(side), randomEnemyMinion, heroSelf, heroOpponent`; triggers
  `battlecry, deathrattle, turnStart(side), turnEnd(side), aura`; keywords
  `Taunt, Charge, DivineShield, Windfury`. Deferred to v1.1: Rush, Lifesteal,
  Poisonous, Stealth, secrets, positional targeting, weapons.

## Protocol (`packages/protocol`, Phase 4)

zod schemas are the source of truth; the engine imports `z.infer` types.
`ClientMessage{v, clientSeq, matchId, command}`; `ServerMessage = events{
serverSeq, ackClientSeq?, events[]} | resync{serverSeq, view} | rejected{
clientSeq, reason} | error`. Events on the wire are always `projectEvents()`
output — never raw engine events. `PROTOCOL_VERSION` is checked at WS handshake;
a mismatch forces resync/reload. `contentVersion` is pinned per match.

## Match server (`apps/match`, Phase 4)

`MatchRoom` is a SQLite-backed Durable Object per match (point-in-time recovery,
no 128 KiB value cap, SQL for the event log). Auth is a short-TTL HMAC match
ticket minted by Next.js after Privy verification, presented via
`Sec-WebSocket-Protocol` (never a query string); the Worker verifies HMAC, `exp`,
`Origin`, and single-use `jti`. Reconnect uses a rotating per-seat token plus
`lastSeenSeq`. One alarm per DO tracks the earliest deadline (turn timeout,
disconnect grace, lobby expiry). Only the engine's own `MatchEnded` event
triggers the Supabase write, idempotent by `matchId`. `Lobby` is a second DO
per room code, state machine `waiting -> connected -> ready -> complete`,
reimplemented from scratch (seats assigned by occupancy, not by identity presence).

## Content pipeline (`packages/content`, Phase 2)

Three layers: `CardDefinition` (immutable per content version), `CardInstance`
(a specific NFT — contract+tokenId, owner snapshot, wear, foil), and runtime
state (the engine). Rarity source of truth is the on-chain `getTokenRarity()`
(1-5) — market-cap-derived stats are dropped from gameplay entirely. A pure
`classify()` function maps normalized NFT attributes to a `CardDefinition`
deterministically (hash-picked keyword pools and effect banks, no I/O, no
tokenId). Contracts are allowlisted per a reviewed registry; anything not
implementing VibeMarket's `BoosterDropV2` interface is blocked until reviewed.
A synthetic starter set (~40 cards, all three types, Taunt included) means a
wallet with zero or sparse NFTs can still build a legal 30-card deck. One read
path: `GET /api/collection?owner=` — used by both the deck builder and the
match server's ownership snapshot, so there is never a second implementation to
drift out of sync.

## Persistence

Supabase tables (Phase 6): `matches`, `match_events`, `content_versions`,
`balance_flags`. The match server flushes the result and full event log on
`MatchEnded`, idempotent by `matchId`. The unauthenticated `POST
/api/matches` write path is retired once the DO becomes the only writer.

## Testing strategy

Engine unit tests import the real `applyCommand` (the current 48 inline test
cases in `apps/web/lib/__tests__/cardMechanics.test.ts` only import a type and
re-implement the arithmetic — that's a rewrite budgeted for Phase 1, not a
port). fast-check property tests cover: mana stays in `[0, maxMana]`, board
never exceeds cap, card-count is conserved, `MatchEnded` fires iff hero HP
<= 0, and no view or projected event ever leaks hidden information. Golden
replays: `(seed, decks, commandLog) -> canonical final-state hash` fixtures.
Headless AI-vs-AI sim in CI catches degenerate cards before they ship.
`@cloudflare/vitest-pool-workers` drives the match server: scripted two-client
match, reconnect, timeout, ticket-replay rejection, seat eviction.

## Non-goals / deferred

Token economics of any kind (see `docs/adr/006-no-token-economics-v1.md`),
ranked matchmaking, spectating, mobile-first layout (Phase 7 does a responsive
pass only, not a redesign), and anything in the "explicitly out of v1" list
above. These are tracked as a v1.1 backlog, not silently dropped.
