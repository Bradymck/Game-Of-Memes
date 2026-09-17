# ADR 005: Short-TTL HMAC match tickets, verified at the edge

## Context

The match server (a Cloudflare Worker) cannot itself run Privy's auth flow,
but must be certain a WebSocket connection claiming to be `playerId` in
`matchId` actually is that authenticated user, exactly once, exactly for that
seat. Passing identity via a query string is visible in logs and proxies;
trusting a client-supplied `playerId` with no verification is what
an earlier sibling prototype does today, and it has no seat-eviction or replay protection
either.

## Decision

Next.js (already holding a verified Privy session) mints a short-TTL HMAC
ticket `{matchId, playerId, jti, exp}` via `/api/match/ticket`. The client
presents it through the `Sec-WebSocket-Protocol` header, never a query string.
The Worker verifies the HMAC signature, `exp`, an `Origin` allowlist, and a
single-use `jti` (replay of the same ticket is rejected); a second connection
attempt for a seat that already has a live socket evicts the first. After
accept, the DO issues its own rotating reconnect token per seat for subsequent
reconnects, decoupled from the original ticket. Both `/api/match/ticket` and
the Worker's `join`/`connect` endpoints are rate-limited per account and IP.

## Consequences

The Worker never needs to talk to Privy or hold a long-lived secret shared
with the client; it only needs the HMAC signing key shared with Next.js. A
leaked or logged ticket is worthless after `exp` or after first use. This adds
one round trip (ticket mint) before the WebSocket connects, and the Worker
becomes a hard dependency on Next.js issuing tickets — acceptable since the
same is already true for every other authenticated route in the app.
