import type { CardDefinition } from "@gom/engine";
import {
  getCollectionEntryByContractAddress,
  isClassifiable,
  resolveInstance,
  classifyResolvedToken,
  type ChainReader,
  type ResolvedTokenMetadata,
} from "@gom/content";
import type { PendingDeckEntry } from "@gom/protocol";

/**
 * Phase 2c server-side pending-card verification. `Lobby.ts` calls this
 * at join/ready for every deck entry that names a design NOT in the
 * published content manifest (`computePendingDefinitionIds`) — the
 * client's own `definitionId` claim for one of these is NEVER trusted on
 * its own; this module independently re-derives it from the owned NFT
 * reference the client also had to supply
 * (`PendingDeckEntry.contractAddress`/`tokenId`) and rejects the whole
 * deck if the claim doesn't match.
 *
 * Verification, per token reference:
 *   1. The collection (`contractAddress`) must be a real, classifiable
 *      registry entry (`COLLECTION_NOT_CLASSIFIABLE` otherwise).
 *   2. On-chain: the CALLING SEAT's own player id (a wallet address —
 *      see `@gom/protocol`'s `IdentityPayload.sub` doc comment) must
 *      actually own `tokenId`, and its on-chain rarity must be > 0
 *      (opened) — both via the injected `ChainReader` (a real `viem`
 *      multicall in production; a small in-memory fake in tests).
 *      Anything else is `TOKEN_NOT_OWNED`.
 *   3. The vendor's own RESOLVED design for this exact token
 *      (`computedMetadataId` + resolved metadata) is fetched via the
 *      injected `VendorTokenFetch` — the SAME per-token endpoint
 *      `packages/content`'s `content:sample-tokens`/`probe-live`
 *      scripts and `chain/resolveOwnedInstances.ts`'s owner-listing path
 *      ultimately read from. A failed/thrown/absent fetch is `VENDOR_
 *      FETCH_FAILED` (surfaced by `Lobby.ts` as an HTTP 502 — this is a
 *      real upstream failure, not the caller's fault). Review finding #3
 *      (MAJOR, fixed): a fetch that DID succeed but reports no
 *      `computedMetadataId` at all is a DIFFERENT, expected outcome (this
 *      token has no resolvable design identity) — that is `NO_METADATA_
 *      CARD` (HTTP 422, the client's claim is simply unplayable online,
 *      never a vendor-is-down error).
 *   4. `@gom/content`'s `resolveInstance`/`classifyResolvedToken` (the
 *      EXACT SAME pure classification every client and the ingest
 *      pipeline use) derives the real `definitionId` and
 *      `CardDefinition` from steps 2-3's verified data. If the derived
 *      id doesn't equal the client's claimed `definitionId`, the whole
 *      deck is rejected as `INVALID_DECK_CLAIM` — the client tried to
 *      claim a card it cannot prove.
 *
 * On success, every verified pending entry's real `CardDefinition` is
 * returned (keyed by its server-derived id) — `Lobby.ts` merges these
 * across both seats into the match's `derivedDefinitions`, stored in
 * `MatchMeta` and shipped to both clients in `welcome`/`resync` so
 * either seat can render the other's pending cards correctly.
 */

export interface VendorResolvedToken {
  /** Review finding #3 (MAJOR, fixed): `undefined` is a REAL, expected
   * outcome — the vendor responded, but this token's rich collection has
   * no resolvable design identity for it at all (the on-chain-tokenURI-
   * equivalent gap — see `@gom/content`'s `instances/resolveInstance.ts`
   * `NO_METADATA` doc comment). This is DIFFERENT from `vendorFetch`
   * itself returning `undefined`/throwing (a genuine upstream failure,
   * mapped to `VENDOR_FETCH_FAILED`/502) — a present `VendorResolvedToken`
   * with `computedMetadataId: undefined` is mapped to the typed
   * `NO_METADATA_CARD` (422) instead, never a 502. */
  computedMetadataId: string | undefined;
  /** On-chain rarity value (0-5) as the vendor's own record has it —
   * ACTUALLY cross-checked (review finding #6, fixed — this field used to
   * be fetched and documented as "cross-checked" but never compared
   * against anything) against the independently-fetched `ChainReader`
   * rarity below: a mismatch means the vendor's record and the real
   * on-chain state disagree on this token's rarity, which the vendor
   * response alone must never be trusted to resolve on its own since the
   * whole point of this verification flow is "the client's claim can't be
   * trusted" — the vendor is a separate, but still third-party, signal,
   * not a substitute for the on-chain read. Rejected as `RARITY_MISMATCH`
   * below. */
  rarityOnChain: number;
  metadata: ResolvedTokenMetadata;
}

export type VendorTokenFetch = (
  contractAddress: string,
  tokenId: string,
) => Promise<VendorResolvedToken | undefined>;

export type ResolvePendingFailureCode =
  | "COLLECTION_NOT_CLASSIFIABLE"
  | "TOKEN_NOT_OWNED"
  | "VENDOR_FETCH_FAILED"
  | "INVALID_DECK_CLAIM"
  | "RARITY_MISMATCH"
  | "GUEST_CANNOT_USE_PENDING"
  | "NO_METADATA_CARD"
  | "VENDOR_BUDGET_EXCEEDED";

export interface ResolvePendingSuccess {
  ok: true;
  /** Every verified entry's real, server-derived `CardDefinition`, keyed
   * by its server-derived id (never the client's claimed id directly —
   * they're required to be equal by the time this returns `ok: true`,
   * but the key is always the value this function itself computed). */
  definitions: Record<string, CardDefinition>;
}

export interface ResolvePendingFailure {
  ok: false;
  code: ResolvePendingFailureCode;
  /** A stable, non-sensitive message — never a raw upstream error string
   * (per the "never publish raw error text" rule: a vendor fetch failure
   * can embed request URLs or, in a misconfigured deployment, a leaked
   * API key). The real detail, if any, is the caller's job to log
   * server-side. */
  message: string;
  contractAddress: string;
  tokenId: string;
}

export type ResolvePendingResult =
  ResolvePendingSuccess | ResolvePendingFailure;

/**
 * Review finding #7 (MINOR, fixed) — a per-lobby cache of already-
 * resolved vendor lookups, keyed by the fetch's own natural key
 * (`contractAddress` + `tokenId`, lowercased) since that's what's known
 * BEFORE a fetch — the cached VALUE carries the resolved
 * `computedMetadataId`. `Lobby.ts` backs this with an in-memory `Map` on
 * the DO instance itself (never `ctx.storage` — losing it on an eviction
 * only ever costs an extra fetch, never correctness) so `ready`'s
 * re-verification of a deck `join` already verified doesn't re-spend
 * vendor quota on the SAME token. Optional — every existing test/caller
 * that doesn't inject one gets the old "always fetch" behavior.
 */
export interface VendorResolveCache {
  get(
    contractAddress: string,
    tokenId: string,
  ): VendorResolvedToken | undefined;
  set(
    contractAddress: string,
    tokenId: string,
    vendor: VendorResolvedToken,
  ): void;
}

/**
 * Review finding #7 (MINOR, fixed) — an injected, per-caller (in
 * practice: per-identity) vendor-fetch BUDGET check, called once per
 * ACTUAL vendor fetch this function is about to make (never for a cache
 * hit, which spends no quota at all). Returns `false` to mean "budget
 * exhausted" — rejected as the typed `VENDOR_BUDGET_EXCEEDED` (mapped by
 * `Lobby.ts` to HTTP 429), never silently throttled or queued. Optional
 * — a caller that doesn't inject one gets unlimited fetches (every
 * existing test).
 */
export type VendorBudgetCheck = () => Promise<boolean>;

/** Review finding #7 (MINOR, fixed): pending refs are re-verified
 * sequentially, one vendor fetch at a time — the SAME collection's
 * ~15s-per-fetch timeout (since lowered to 5s, `wieldClient.ts`) times
 * up to 30 refs (a full deck) meant a single join/ready call could hold
 * a vendor-side connection open for minutes, and re-ran on EVERY re-join
 * and at `ready` regardless of whether `join` had already verified the
 * identical deck. Bounded to 4 in-flight fetches at a time — enough to
 * meaningfully parallelize a full 30-ref deck without the concurrency
 * itself becoming a second quota-abuse vector. */
const VENDOR_FETCH_CONCURRENCY = 4;

export interface ResolvePendingDeps {
  chain: ChainReader;
  vendorFetch: VendorTokenFetch;
  contentVersion: string;
  cache?: VendorResolveCache;
  budgetCheck?: VendorBudgetCheck;
}

/** Generic bounded-concurrency runner: at most `concurrency` `worker`
 * calls in flight at once. Same pattern `@gom/content`'s
 * `chain/resolveOwnedInstances.ts` already uses for its own fallback
 * metadata-fetch phase — duplicated here (not imported) since that
 * function is private to its own module and this package's own
 * "apps/match changes stay localized" scope doesn't extend to exporting
 * new cross-package internals for a four-line utility. */
async function mapWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  async function runner(): Promise<void> {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      await worker(items[index]!);
    }
  }
  const poolSize = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: poolSize }, runner));
}

function groupByContract(
  refs: readonly PendingDeckEntry[],
): Map<string, PendingDeckEntry[]> {
  const groups = new Map<string, PendingDeckEntry[]>();
  for (const ref of refs) {
    const key = ref.contractAddress.toLowerCase();
    const list = groups.get(key);
    if (list) list.push(ref);
    else groups.set(key, [ref]);
  }
  return groups;
}

/**
 * Verifies and re-derives every pending deck entry for ONE seat's own
 * linked WALLETS. Fails CLOSED on the first problem found (never a
 * partial success) — an invalid/unownable pending claim invalidates the
 * whole deck submission, per the plan's "the server must NOT trust the
 * client" rule; there is no safe partial acceptance of "some of your
 * pending cards are fine."
 *
 * REVIEW FINDING #2 (BLOCKER, fixed) — this used to take a single
 * `owner: string`, which `Lobby.ts` populated from the identity token's
 * `sub` (a Privy user id / DID, or a `guest:<uuid>` id — NEVER a wallet
 * address; see `@gom/protocol`'s `IdentityPayloadSchema` doc comment).
 * Comparing a DID to an on-chain `ownerOf` result (an address) could
 * NEVER match, for ANY real player — every legitimate pending-card claim
 * was rejected, unconditionally. This now takes `wallets: readonly
 * string[]` — the identity token's own linked-wallet list (`Lobby.ts`
 * stores it on the seat at join time) — and checks a token's on-chain
 * owner against THAT, never `sub`.
 *
 * A guest identity's `wallets` is always `[]` (a guest owns no wallet by
 * construction) — `refs.length > 0 && wallets.length === 0` is rejected
 * immediately, before any chain/vendor call, as `GUEST_CANNOT_USE_
 * PENDING` (a guest cannot own an NFT, so there is nothing to verify).
 */
export async function resolvePendingCards(
  wallets: readonly string[],
  refs: readonly PendingDeckEntry[],
  deps: ResolvePendingDeps,
): Promise<ResolvePendingResult> {
  if (refs.length === 0) return { ok: true, definitions: {} };

  if (wallets.length === 0) {
    return {
      ok: false,
      code: "GUEST_CANNOT_USE_PENDING",
      message:
        "this identity has no linked wallet and cannot claim a pending card",
      contractAddress: refs[0]!.contractAddress,
      tokenId: refs[0]!.tokenId,
    };
  }
  const walletsLower = new Set(wallets.map((w) => w.toLowerCase()));

  const definitions: Record<string, CardDefinition> = {};

  for (const [contractLower, contractRefs] of groupByContract(refs)) {
    const registryEntry = getCollectionEntryByContractAddress(contractLower);
    if (!registryEntry || !isClassifiable(registryEntry.policy)) {
      return {
        ok: false,
        code: "COLLECTION_NOT_CLASSIFIABLE",
        message: "this contract is not a classifiable collection",
        contractAddress: contractLower,
        tokenId: contractRefs[0]!.tokenId,
      };
    }

    const tokenIds = contractRefs.map((r) => r.tokenId);
    const [owners, rarities] = await Promise.all([
      deps.chain.getOwners(registryEntry.contractAddress, tokenIds),
      deps.chain.getRarities(registryEntry.contractAddress, tokenIds),
    ]);

    // Phase A: ownership/rarity — cheap (already-batched chain reads,
    // no per-ref network call), sequential, fails closed in original
    // order exactly as before.
    for (let i = 0; i < contractRefs.length; i++) {
      const ref = contractRefs[i]!;
      const tokenOwner = owners[i];
      const rarityOnChain = rarities[i];

      if (!tokenOwner || !walletsLower.has(tokenOwner.toLowerCase())) {
        return {
          ok: false,
          code: "TOKEN_NOT_OWNED",
          message: "token is not owned by any of this seat's linked wallets",
          contractAddress: registryEntry.contractAddress,
          tokenId: ref.tokenId,
        };
      }
      if (!rarityOnChain || rarityOnChain <= 0) {
        return {
          ok: false,
          code: "TOKEN_NOT_OWNED",
          message: "token is unopened (on-chain rarity 0)",
          contractAddress: registryEntry.contractAddress,
          tokenId: ref.tokenId,
        };
      }
    }

    // Phase B: vendor resolution — review finding #7 (MINOR, fixed).
    // Cache hits spend no quota and no network call at all; only actual
    // cache-miss fetches run, bounded to `VENDOR_FETCH_CONCURRENCY` in
    // flight and gated per-fetch by `deps.budgetCheck`.
    type VendorOutcome =
      | { ok: true; vendor: VendorResolvedToken }
      | { ok: false; code: ResolvePendingFailureCode; message: string };

    const outcomes: VendorOutcome[] = new Array(contractRefs.length);
    const cacheMissIndices: number[] = [];
    for (let i = 0; i < contractRefs.length; i++) {
      const ref = contractRefs[i]!;
      const cached = deps.cache?.get(
        registryEntry.contractAddress,
        ref.tokenId,
      );
      if (cached) {
        outcomes[i] = { ok: true, vendor: cached };
      } else {
        cacheMissIndices.push(i);
      }
    }

    await mapWithConcurrency(
      cacheMissIndices,
      VENDOR_FETCH_CONCURRENCY,
      async (i) => {
        const ref = contractRefs[i]!;
        if (deps.budgetCheck && !(await deps.budgetCheck())) {
          outcomes[i] = {
            ok: false,
            code: "VENDOR_BUDGET_EXCEEDED",
            message: "vendor fetch budget exceeded for this identity",
          };
          return;
        }
        let vendor: VendorResolvedToken | undefined;
        try {
          vendor = await deps.vendorFetch(
            registryEntry.contractAddress,
            ref.tokenId,
          );
        } catch {
          outcomes[i] = {
            ok: false,
            code: "VENDOR_FETCH_FAILED",
            message: "vendor resolved-metadata fetch failed",
          };
          return;
        }
        if (!vendor) {
          outcomes[i] = {
            ok: false,
            code: "VENDOR_FETCH_FAILED",
            message: "vendor returned no resolved metadata for this token",
          };
          return;
        }
        deps.cache?.set(registryEntry.contractAddress, ref.tokenId, vendor);
        outcomes[i] = { ok: true, vendor };
      },
    );

    // Phase C: process every outcome in ORIGINAL ref order — same
    // fail-closed-on-first-problem semantics as the pre-finding-#7
    // sequential version, just fed by the (possibly concurrently/cache-
    // resolved) outcomes above instead of an inline `await` per ref.
    for (let i = 0; i < contractRefs.length; i++) {
      const ref = contractRefs[i]!;
      const rarityOnChain = rarities[i]!;
      const outcome = outcomes[i]!;

      if (!outcome.ok) {
        return {
          ok: false,
          code: outcome.code,
          message: outcome.message,
          contractAddress: registryEntry.contractAddress,
          tokenId: ref.tokenId,
        };
      }
      const { vendor } = outcome;

      // Review finding #3 (MAJOR, fixed): a vendor response with NO
      // `computedMetadataId` at all is a real, expected outcome — this
      // token has no resolvable design identity, not a vendor failure.
      // Rejected as a typed 422 (`NO_METADATA_CARD`), never the 502
      // `VENDOR_FETCH_FAILED` this used to collapse into (which told a
      // completely normal case's caller "the vendor is down").
      if (!vendor.computedMetadataId) {
        return {
          ok: false,
          code: "NO_METADATA_CARD",
          message: "this token has no resolvable vendor design identity",
          contractAddress: registryEntry.contractAddress,
          tokenId: ref.tokenId,
        };
      }

      // Review finding #6 (fixed): the vendor's own rarity record is a
      // third-party signal, never trusted alone — it must agree with the
      // independently-fetched on-chain rarity above. A disagreement means
      // either the vendor is stale/wrong or something is actively being
      // spoofed; either way this pending claim cannot be verified safely.
      if (vendor.rarityOnChain !== rarityOnChain) {
        return {
          ok: false,
          code: "RARITY_MISMATCH",
          message:
            "vendor-reported rarity does not match the independently-verified on-chain rarity",
          contractAddress: registryEntry.contractAddress,
          tokenId: ref.tokenId,
        };
      }

      const resolved = resolveInstance({
        contractAddress: registryEntry.contractAddress,
        chainId: 8453,
        tokenId: ref.tokenId,
        rarityOnChain,
        computedMetadataId: vendor.computedMetadataId,
        metadata: vendor.metadata,
        registryEntry,
        contentVersion: deps.contentVersion,
      });
      if (!resolved.ok) {
        return {
          ok: false,
          code: "VENDOR_FETCH_FAILED",
          message: `token failed to resolve (${resolved.code})`,
          contractAddress: registryEntry.contractAddress,
          tokenId: ref.tokenId,
        };
      }
      if (resolved.definitionId !== ref.definitionId) {
        return {
          ok: false,
          code: "INVALID_DECK_CLAIM",
          message:
            "claimed definitionId does not match the server-derived id for this token",
          contractAddress: registryEntry.contractAddress,
          tokenId: ref.tokenId,
        };
      }

      definitions[resolved.definitionId] = classifyResolvedToken({
        rarityOnChain,
        computedMetadataId: vendor.computedMetadataId,
        metadata: vendor.metadata,
        registryEntry,
      });
    }
  }

  return { ok: true, definitions };
}
