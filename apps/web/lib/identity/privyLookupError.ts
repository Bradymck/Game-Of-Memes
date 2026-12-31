/**
 * Isolated in its own dependency-free module — deliberately NOT declared
 * inside `privyVerifier.ts` — so importing it as a VALUE (not just a
 * type) never transitively pulls in `@privy-io/server-auth`. That SDK
 * actively refuses to load under this project's default `jsdom` test
 * environment ("cannot be used in a browser environment" — see
 * `__tests__/privyVerifier.test.ts`'s top comment, which overrides to
 * `@vitest-environment node` specifically because of this).
 * `handleIdentityRequest.ts` needs `instanceof PrivyLookupFailedError` at
 * RUNTIME under plain jsdom (its own tests carry no such override — see
 * `route.test.ts`'s top comment on why `handleIdentityRequest.ts` must
 * stay free of any `@privy-io/server-auth` dependency), so it imports
 * this class from here, never from `privyVerifier.ts` itself (which
 * re-exports it for callers that don't care about that distinction).
 */

/**
 * Residual 4 (LOW, fixed): thrown by `privyVerifier.ts`'s
 * `resolveVerifiedCaller` when a Privy access token verified successfully
 * but resolving its linked wallets failed (network blip, Privy rate
 * limit, upstream outage) — see that function's own doc comment for the
 * full story of the silent-guest-downgrade bug this replaces.
 * `handleIdentityRequest.ts` catches this specifically and returns a
 * typed 503 `IDENTITY_LOOKUP_FAILED` instead of a 401, so a real holder
 * sees a retryable error rather than being silently minted a
 * guest-shaped identity.
 */
export class PrivyLookupFailedError extends Error {
  readonly userId: string;

  constructor(userId: string) {
    super(`Privy linked-wallet lookup failed for user ${userId}`);
    this.name = "PrivyLookupFailedError";
    this.userId = userId;
  }
}
