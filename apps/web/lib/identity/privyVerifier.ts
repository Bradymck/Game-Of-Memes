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
 */
import { PrivyClient } from "@privy-io/server-auth";
import { IDENTITY_MAX_WALLETS } from "@gom/protocol";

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
   * absent header. A wallet-LOOKUP failure (as opposed to a token-
   * VERIFICATION failure) never fails the whole call — see
   * `createPrivyVerifier`'s doc comment on why it degrades to `wallets:
   * []` instead. */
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
 * test's stub doesn't need to fabricate irrelevant fields. */
interface LinkedWalletAccountLike {
  type: string;
  address?: string;
}

function normalizeWallets(
  accounts: readonly LinkedWalletAccountLike[],
): string[] {
  const seen = new Set<string>();
  for (const account of accounts) {
    if (account.type !== "wallet") continue;
    if (typeof account.address !== "string" || account.address.length === 0) {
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

/**
 * The post-token-verification half of `verify()` — resolving `userId`
 * into a full `VerifiedPrivyCaller` via `lookup`. Extracted (and
 * exported) so this degrade-on-lookup-failure behavior is directly unit-
 * testable without a real, correctly-signed Privy token: `createPrivyVerifier`'s
 * `verify()` below is a thin wrapper that calls the real
 * `client.verifyAuthToken` first, then delegates here.
 */
export async function resolveVerifiedCaller(
  userId: string,
  lookup: PrivyUserLookup,
): Promise<VerifiedPrivyCaller> {
  // A wallet-lookup failure (network blip, Privy rate limit) is NEVER
  // treated as an auth failure — the token itself already verified.
  // Degrading to `wallets: []` means this caller is treated like a guest
  // for pending-card purposes (can't submit one this request) rather
  // than being locked out of the lobby entirely over a transient,
  // unrelated API hiccup.
  let wallets: string[] = [];
  try {
    wallets = await lookup.getLinkedWallets(userId);
  } catch {
    wallets = [];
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
