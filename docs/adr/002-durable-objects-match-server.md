# ADR 002: Cloudflare Durable Objects for match state

## Context

PVP needs one authoritative process per in-progress match, holding hidden
state (both hands, the deck order, the RNG seed) that must never reach the
client. An earlier sibling prototype's model — each client runs its own local simulation and
races to `POST /complete` first — has no server authority at all: whichever
device posts first wins, unverified.

`boardgame.io` was evaluated and rejected: its transport assumes a long-lived
Node/socket.io process, which does not map onto Durable Object hibernation and
alarms; its generic moves/phases model fights the engine's own sequential
effect-resolution queue; and a black-box third-party core is a bad fit for a
system with real match outcomes to audit.

## Decision

One `MatchRoom` Durable Object per match, SQLite-backed (`new_sqlite_classes`:
point-in-time recovery, no 128 KiB value cap, SQL for the event log). WebSocket
Hibernation API with per-player tags; broadcasts are always `projectEvents()`
output, computed per socket. A second `Lobby` DO per room code handles
matchmaking-by-code before a match exists. One alarm per DO tracks the
earliest deadline (turn timeout, disconnect grace, lobby expiry) rather than
one timer per concern.

## Consequences

Hand-rolling the match server (~1500 lines estimated) costs more upfront than
adopting a framework, but keeps the transport auditable and matches the
platform's actual primitives (hibernation, alarms, per-object SQLite) instead
of fighting them. `apps/match` is scaffolded empty in Phase 0; the real build
is Phase 4.
