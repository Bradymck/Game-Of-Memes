/**
 * Wraps `@privy-io/server-auth`'s `PrivyClient.verifyAuthToken` (+, as of
 * review finding #2, `getUser`) behind a tiny interface so `app/api/lobby/
 * identity/route.ts` (and its tests) depend on `PrivyVerifier`, never the
 * concrete SDK client directly — per this stage's own hard rule ("the
 * Privy-verified path is unit-tested with a stubbed verifier, never with
 * a real login"), a test constructs a `PrivyVerifier` by hand (no
 * network, no real Privy app) instead of mocking module internals.
 *
 * REVIEW FINDING #2 (BLOCKER, fixed) — SUPERSEDES this file's earlier
 * decision: this used to return ONLY the verified caller's Privy `userId`
 * (DID), deliberately never a wallet address, reasoning that resolving
 * one needed a rate-limited `getUser` call and would fail for a
 * wallet-less (email/social-only) user. That reasoning held for what the
 * identity token's `sub` should be (still the Privy user id — never a
 * wallet address, see `@gom/protocol`'s `IdentityPayloadSchema` doc
 * comment), but missed that `apps/match`'s `resolvePendingCards` had NO
 * OTHER FIELD to check ownership against: it compared `sub` (a DID) to an
 * on-chain `ownerOf` result (a wallet address) — a comparison that could
 * NEVER pass, for ANY real player, live-blocking every legitimate pending-
 * card claim. This file now ALSO resolves the caller's linked wallet
 * addresses via `client.getUser(userId)` and carries them as `wallets` —
 * `route.ts`'s identity payload puts them in a SEPARATE `wallets` field,
 * never overloading `sub`. A user with no linked wallet (email/social
 * login only) still verifies fine; `wallets` is simply `[]` for them,
 * exactly like a guest identity — they just can't submit a pending NFT
 * card (nothing to prove ownership with), which is correct, not a bug.
 *
 * The wallet lookup is its OWN injectable interface (`PrivyUserLookup`),
 * not inlined into `verify()`, for two reasons: (1) `client.getUser` is
 * Privy's own documented strictly-rate-limited method (its non-rate-
 * limited alternative needs a Privy ID TOKEN, a different credential this
 * route never receives — only an ACCESS token, from `getAccessToken()`),
 * so a caller wanting to swap in a cached/batched/id-token-based lookup
 * later can do so without touching `verify()`'s own logic; (2) it keeps
 * this stage's hard rule intact — a test stubs `PrivyUserLookup` too, no
 * real Privy network call, ever, in tests.
 *
 * RESIDUAL 1 (HIGH, fixed) — `normalizeWallets` used to keep EVERY
 * `linkedAccounts` entry of `type === "wallet"` regardless of its
 * `chainType`, then capped the result at `IDENTITY_MAX_WALLETS` (5). A
 * Privy user can link Solana wallets too (base58 addresses, never able
 * to own an EVM NFT) — a user with 5+ Solana wallets and exactly ONE
 * relevant EVM wallet could have that EVM wallet pushed out of the
 * 5-slot cap entirely by Solana entries earlier in `linkedAccounts`,
 * leaving `wallets` with zero EVM addresses and every legitimate pending
 * NFT claim failing `TOKEN_NOT_OWNED` downstream. `normalizeWallets` now
 * only ever considers `chainType === "ethereum"` entries whose `address`
 * matches a real EVM address shape BEFORE counting toward the cap — a
 * Solana (or any other non-EVM) linked account never occupies a slot at
 * all.
 *
 * RESIDUAL 4 (LOW, fixed) — see `PrivyLookupFailedError` and
 * `resolveVerifiedCaller` below: a wallet-lookup failure is no longer
 * silently swallowed into `wallets: []`.
 */
import { PrivyClient } from "@privy-io/server-auth";
import { IDENTITY_MAX_WALLETS } from "@gom/protocol";
import { PrivyLookupFailedError } from "./privyLookupError";

/** Residual 1 (HIGH): the exact EVM address shape `@gom/protocol`'s
 * `WALLET_ADDRESS_PATTERN` requires downstream (lowercase `0x` + 40 hex
 * digits) — checked case-insensitively here since Privy's own
 * `linkedAccounts` addresses may be checksummed/mixed-case; this module
 * lowercases before adding to `wallets`, same as before. */
const EVM_ADDRESS_SHAPE = /^0x[0-9a-fA-F]{40}$/;

export interface VerifiedPrivyCaller {
  /** The verified caller's Privy user id (DID) — `route.ts` mints the
   * identity token's `sub` from this. NEVER a wallet address — see
   * `wallets` below for the field that actually carries one. */
  userId: string;
  /** Every wallet address linked to this Privy user (embedded AND
   * external — anything `getUser`'s `linkedAccounts` reports with
   * `type === "wallet"`), lowercased, deduplicated, and capped at
   * `IDENTITY_MAX_WALLETS` (`@gom/protocol`'s `IdentityPayloadSchema`
   * bound — enforced here too so a caller of this module directly never
   * has to trust a downstream schema to catch an oversized list). `[]`
   * for a user with no linked wallet (email/social login only) — never a
   * verification failure on its own. */
  wallets: string[];
}

export interface PrivyVerifier {
  /** Verifies a Privy access token AND resolves the caller's linked
   * wallets. Returns `null` (never throws) for anything invalid/expired/
   * malformed — `route.ts` maps `null` straight to a 401, exactly like an
   * absent header. Residual 4 (LOW, fixed): a wallet-LOOKUP failure (as
   * opposed to a token-VERIFICATION failure) is a DIFFERENT outcome —
   * this rejects with `PrivyLookupFailedError` instead of resolving
   * `null`, so `handleIdentityRequest.ts` can tell "invalid token" (401)
   * apart from "valid token, Privy's wallet API is unreachable right
   * now" (503, retryable) — see that error class's own doc comment. */
  verify(token: string): Promise<VerifiedPrivyCaller | null>;
}

/** The one thing `createPrivyVerifier` needs beyond token verification —
 * isolated so tests inject a stub instead of exercising a real, rate-
 * limited Privy API call. */
export interface PrivyUserLookup {
  getLinkedWallets(userId: string): Promise<string[]>;
}

/** Minimal shape this module actually reads off a `getUser` linked
 * account — never the full SDK `LinkedAccountWithMetadata` union — so a
 * test's stub doesn't need to fabricate irrelevant fields. `chainType`
 * (residual 1, HIGH) is Privy's own documented field on a `wallet`-type
 * linked account (`WalletWithMetadata.chainType`, e.g. `"ethereum"` |
 * `"solana"`) distinguishing which chain the address belongs to. */
interface LinkedWalletAccountLike {
  type: string;
  address?: string;
  chainType?: string;
}

function normalizeWallets(
  accounts: readonly LinkedWalletAccountLike[],
): string[] {
  const seen = new Set<string>();
  for (const account of accounts) {
    if (account.type !== "wallet") continue;
    // Residual 1 (HIGH): a non-EVM linked wallet (Solana's `chainType`
    // is `"solana"`, a base58 address) can never own an EVM NFT and must
    // never occupy one of the `IDENTITY_MAX_WALLETS` slots below — see
    // this file's top doc comment for the real-player scenario this
    // fixes (several Solana wallets pushing the one relevant EVM wallet
    // out of the cap).
    if (account.chainType !== "ethereum") continue;
    if (
      typeof account.address !== "string" ||
      !EVM_ADDRESS_SHAPE.test(account.address)
    ) {
      continue;
    }
    seen.add(account.address.toLowerCase());
    if (seen.size >= IDENTITY_MAX_WALLETS) break;
  }
  return [...seen];
}

export function createPrivyUserLookup(client: PrivyClient): PrivyUserLookup {
  return {
    async getLinkedWallets(userId: string): Promise<string[]> {
      const user = await client.getUser(userId);
      return normalizeWallets(
        (user.linkedAccounts ?? []) as LinkedWalletAccountLike[],
      );
    },
  };
}

/** Residual 4 (LOW, fixed): re-exported here for convenience (most
 * callers importing `PrivyVerifier`/`resolveVerifiedCaller` also want
 * this), but DEFINED in `./privyLookupError` — a dependency-free module —
 * so a caller that only needs `instanceof PrivyLookupFailedError` (e.g.
 * `handleIdentityRequest.ts`) can import it WITHOUT transitively pulling
 * in `@privy-io/server-auth`, which this file imports at module scope
 * and which actively refuses to load under this project's default
 * `jsdom` test environment. See `./privyLookupError`'s own doc comment. */
export { PrivyLookupFailedError };

/**
 * The post-token-verification half of `verify()` — resolving `userId`
 * into a full `VerifiedPrivyCaller` via `lookup`. Extracted (and
 * exported) so this failure-handling behavior is directly unit-testable
 * without a real, correctly-signed Privy token: `createPrivyVerifier`'s
 * `verify()` below is a thin wrapper that calls the real
 * `client.verifyAuthToken` first, then delegates here — a rejection from
 * this function propagates straight through `verify()` uncaught (no
 * `try`/`catch` wraps this call there), which is exactly the point: only
 * the token-verification step ever maps to `null`.
 */
export async function resolveVerifiedCaller(
  userId: string,
  lookup: PrivyUserLookup,
): Promise<VerifiedPrivyCaller> {
  let wallets: string[];
  try {
    wallets = await lookup.getLinkedWallets(userId);
  } catch {
    // Residual 4 (LOW, fixed): see `PrivyLookupFailedError`'s doc
    // comment — never degrade to `wallets: []` here, since that's
    // indistinguishable from a real wallet-less guest/social login.
    throw new PrivyLookupFailedError(userId);
  }
  return { userId, wallets };
}

export function createPrivyVerifier(
  appId: string,
  appSecret: string,
  userLookup?: PrivyUserLookup,
): PrivyVerifier {
  const client = new PrivyClient(appId, appSecret);
  const lookup = userLookup ?? createPrivyUserLookup(client);
  return {
    async verify(token: string): Promise<VerifiedPrivyCaller | null> {
      let userId: string;
      try {
        const claims = await client.verifyAuthToken(token);
        if (!claims.userId) return null;
        userId = claims.userId;
      } catch {
        // Expired/malformed/wrong-app token, or a transient Privy API
        // error — all treated identically as "not verified" here;
        // `route.ts` doesn't distinguish reasons in its 401 response
        // (never echoing raw SDK error text to the client — see
        // LESSONS.md's "never publish raw error text" rule).
        return null;
      }
      return resolveVerifiedCaller(userId, lookup);
    },
  };
}
