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
 *      ultimately read from. A failed/empty fetch is `VENDOR_FETCH_
 *      FAILED` (surfaced by `Lobby.ts` as an HTTP 502 — this is a real
 *      upstream failure, not the caller's fault).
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
  computedMetadataId: string;
  /** On-chain rarity value (0-5) as the vendor's own record has it —
   * cross-checked against the independently-fetched `ChainReader` rarity
   * below rather than trusted alone, since this whole flow exists
   * because the CLIENT's claims can't be trusted; the vendor response is
   * a separate, but still third-party, signal. */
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
  | "INVALID_DECK_CLAIM";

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

export type ResolvePendingResult = ResolvePendingSuccess | ResolvePendingFailure;

export interface ResolvePendingDeps {
  chain: ChainReader;
  vendorFetch: VendorTokenFetch;
  contentVersion: string;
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
 * wallet (`owner`). Fails CLOSED on the first problem found (never a
 * partial success) — an invalid/unownable pending claim invalidates the
 * whole deck submission, per the plan's "the server must NOT trust the
 * client" rule; there is no safe partial acceptance of "some of your
 * pending cards are fine."
 */
export async function resolvePendingCards(
  owner: string,
  refs: readonly PendingDeckEntry[],
  deps: ResolvePendingDeps,
): Promise<ResolvePendingResult> {
  if (refs.length === 0) return { ok: true, definitions: {} };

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

    for (let i = 0; i < contractRefs.length; i++) {
      const ref = contractRefs[i]!;
      const tokenOwner = owners[i];
      const rarityOnChain = rarities[i];

      if (!tokenOwner || tokenOwner.toLowerCase() !== owner.toLowerCase()) {
        return {
          ok: false,
          code: "TOKEN_NOT_OWNED",
          message: "token is not owned by this seat's wallet",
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

      let vendor: VendorResolvedToken | undefined;
      try {
        vendor = await deps.vendorFetch(registryEntry.contractAddress, ref.tokenId);
      } catch {
        return {
          ok: false,
          code: "VENDOR_FETCH_FAILED",
          message: "vendor resolved-metadata fetch failed",
          contractAddress: registryEntry.contractAddress,
          tokenId: ref.tokenId,
        };
      }
      if (!vendor) {
        return {
          ok: false,
          code: "VENDOR_FETCH_FAILED",
          message: "vendor returned no resolved metadata for this token",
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
