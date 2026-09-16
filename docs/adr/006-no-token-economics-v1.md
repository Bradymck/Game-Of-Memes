# ADR 006: No token economics in v1

## Context

`SoulTokenV2` (`lib/soulContract.ts`) let the browser call
`recordGameWin()`/`recordGameLoss()` directly, with no arguments, crediting
`msg.sender`. Losing a match minted 1 SOUL to whoever called the loss function
— which anyone could do by calling the contract directly, with no match having
occurred at all. There is no server in this design that could have verified
the match result before that mint, because match results were never computed
server-side to begin with. Retrofitting server verification onto an existing
deployed contract with this shape is not a small fix: it needs a server that
can attest to outcomes (which this whole plan is building) wired to a contract
that trusts that server (which does not exist), or a contract redesign.

## Decision

No token or on-chain settlement in v1. `SoulTokenV2` integration is deleted
outright (Phase 0): `lib/soulContract.ts`, the `recordWin`/`recordLoss` calls
and SOUL balance UI in the game-over screen, `useSouls`, `soul-counter.tsx`.
Match results live off-chain in Supabase only (Phase 6). If token economics
return, they get their own ADR, their own contract design, and an explicit
owner decision — nothing in this architecture assumes or depends on one.

## Consequences

The farmable mint-on-loss loop disappears with the deletion — there is
nothing left to exploit because there is nothing left that mints. The
game-over screen keeps working without it (match stats display, Supabase
match-history POST). This is a scope cut, not a deferred feature with a
placeholder: nothing in `packages/engine`, `packages/protocol`, or the match
server has a hook for token settlement to plug into later. Adding it back is
new design work, by design.
