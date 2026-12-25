# ADR 004: Wallet-collection model replaces in-app pack opening

## Context

The in-app VRF pack-opening ceremony (`hooks/usePythVRF.ts`, `app/draft/*`,
`components/pack-opening/*`) re-implements ownership pre-checks, a two-phase
reveal, a background art updater, and contract error decoding — against a
BoosterDropV2 contract the game doesn't operate. Its own hardcoded stat stub
(`{3,3,2}`) is worse than what the existing `/api/cards` read path already
computes. Two further findings sealed this: `sessionStorage("draftedCards")`,
the only bridge from the ceremony into a match, is written nowhere in the
codebase — opening a pack in-app has zero effect on gameplay — and a third,
independent wallet-read implementation (`lib/openedCards.ts`) duplicates the
same on-chain checks a third way.

## Decision

Players open packs on Vibe Market's own site (or any marketplace/secondary
route). The game has exactly one read path for owned cards:
`resolveOwnedInstances` in `packages/content`, used identically by
`GET /api/collection` (Next.js) and the match server's ready-check ownership
snapshot (Cloudflare Worker). In-app pack opening is deleted in Phase 2.

## Consequences

One ownership/rarity implementation instead of three. No entropy-fee UX, no
polling-loop reveal state to maintain, no contract-error-decode table to keep
in sync with a contract the game doesn't control. The tradeoff, named
explicitly: a player whose pack is sealed and who has no access to Vibe
Market's site has no in-app way to open it. Accepted per the owner's stated
model — packs opened anywhere still show up via the wallet read path.
