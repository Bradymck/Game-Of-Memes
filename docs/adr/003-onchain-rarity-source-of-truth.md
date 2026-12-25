# ADR 003: On-chain rarity is the only rarity

## Context

Two rarity sources currently exist: the on-chain `getTokenRarity()` (1-5, set
at mint/reveal) and a market-cap-derived tier computed client-side from live
token price (`lib/marketStats.ts`'s `calculateRarity`/`calculateCardStats`).
The market-derived one silently wins today wherever both are read, and it
drifts hourly with price — meaning card power in a card game changes while
nobody is looking, with no replay and no way to reason about balance.

## Decision

Gameplay rarity is on-chain `getTokenRarity()` only. Market data (price, market
cap) is dropped from gameplay entirely — no stats derivation, no badges, no
influence on card power. The engine's `CardDefinition.rarity` is the 5-tier
on-chain enum.

## Consequences

Card power is stable and replayable: a match played today and replayed next
year from its command log produces the same result, because rarity — and
therefore base stats — never depends on a live price feed. Market data may
still be shown in UI as flavor/context, but it cannot touch `CardDefinition`
or `MatchState`. The classifier and content pipeline (`packages/content`,
Phase 2) are built against this constraint from the start.
