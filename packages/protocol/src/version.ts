/**
 * The wire protocol version. Bumped whenever `ClientMessageSchema` or
 * `ServerMessageSchema`'s shape changes in a way an older client/server
 * could misinterpret (adding a new discriminated-union member is usually
 * safe for a *tolerant* reader, but this repo treats any change as a bump
 * until a real deprecation policy exists — see `docs/adr` when one is
 * written).
 *
 * Checked at the WebSocket handshake (`apps/match/src/index.ts`'s `/match/
 * :id/ws` route reads it off the ticket/subprotocol before upgrading) and
 * on every `ClientMessage` the `MatchRoom` DO receives — a mismatch never
 * reaches `applyCommand`; the caller gets `rejected`/`error` and must
 * resync or reload. See `__tests__/version.test.ts`.
 */
export const PROTOCOL_VERSION = 1 as const;

export type ProtocolVersion = typeof PROTOCOL_VERSION;
