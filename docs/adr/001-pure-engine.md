# ADR 001: Pure, platform-free rules engine

## Context

The current rules engine is a set of closures inside a React Context
(`apps/web/lib/game-context.tsx`). It cannot run outside a browser, cannot be
unit-tested without mounting React, and cannot be the authority for a server
because it isn't callable from a server. Presentation state (`selectedCard`,
`dyingMinions`, `matchStartTime`) is mixed into the same object as rules state,
and a 1200ms `setTimeout` dissolve animation lives inside combat resolution.

## Decision

Extract the rules into `packages/engine`: a dependency-free TypeScript package
exposing one authority function, `applyCommand(state, command, ctx) ->
{ok, state, events} | {ok:false, error}`. No React, no DOM, no Node built-ins,
no `fetch`, no wall-clock reads. Presentation state is not part of `MatchState`
— the client derives it locally from events.

## Consequences

The same engine runs in the browser (single-player, `packages/ai` driving the
opponent) and on the match server (Durable Objects) with zero forking. It is
independently unit-testable, property-testable, and replayable from a command
log. The cost is a real rewrite of `lib/game-context.tsx`'s logic (Phase 1),
not a mechanical extraction — the current file mixes rules and presentation
too tightly to split by moving code around.
