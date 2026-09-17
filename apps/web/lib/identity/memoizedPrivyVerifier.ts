/**
 * Finding 13: `route.ts`'s real `PrivyVerifier` used to call
 * `createPrivyVerifier(appId, appSecret)` — which builds a real
 * `@privy-io/server-auth` `PrivyClient`, meant to be constructed once and
 * reused, per that SDK's own docs — INSIDE its `verify()` closure, i.e. a
 * fresh `PrivyClient` on every single identity-mint request rather than
 * once for the life of the process.
 *
 * Extracted into its own tiny module (rather than fixed inline in
 * `route.ts`) so this memoization logic is unit-testable with a fake
 * factory: `route.ts` itself can never be imported directly under this
 * project's default jsdom test environment (it pulls in the real
 * `@privy-io/server-auth`, which refuses to load there — see
 * `app/api/lobby/identity/__tests__/route.test.ts`'s own top comment),
 * but this file has no such dependency at all.
 */
import type { PrivyVerifier } from "./privyVerifier";

/**
 * Wraps `build` (in production, `createPrivyVerifier`) so it's only ever
 * actually invoked again when the `(appId, appSecret)` pair it's called
 * with CHANGES from the last call — the common case (one real Privy app
 * configured for the whole process lifetime) calls `build` exactly once,
 * no matter how many requests `verify()` handles afterward.
 */
export function createMemoizedPrivyVerifierFactory(
  build: (appId: string, appSecret: string) => PrivyVerifier,
): (appId: string, appSecret: string) => PrivyVerifier {
  let cachedKey: string | null = null;
  let cached: PrivyVerifier | null = null;

  return (appId: string, appSecret: string): PrivyVerifier => {
    const key = `${appId}:${appSecret}`;
    if (!cached || cachedKey !== key) {
      cached = build(appId, appSecret);
      cachedKey = key;
    }
    return cached;
  };
}
