import { z } from "zod";

/**
 * The committed shape of `packages/content/raw/tokens/<slug>.json` — the
 * ROUND-TRIP GATE's fixture data (mandatory, permanent): a handful of
 * REAL, live boosterbox records per collection, fetched once by
 * `pipeline/sampleTokens.ts` (`content:sample-tokens`) from the vendor's
 * per-token RESOLVED-design endpoint (`GET /vibe/boosterbox/?
 * contractAddress=...&tokenId=...&chainId=8453&includeMetadata=true`,
 * API-KEY required) and committed so `__tests__/roundTrip.test.ts` and
 * `content:verify` can both replay `instances/resolveInstance.ts`
 * against real data without a network call on every test run.
 *
 * PHASE 2C REWRITE: this used to store a raw ERC-721 tokenURI JSON blob
 * (an opaque `z.record(...)`) — the shape `resolveInstance` no longer
 * takes as its primary input (see that file's header comment for why:
 * the tokenURI never carries the vendor's own `computedMetadataId`, the
 * one signal that survives a catalog republish). This schema now mirrors
 * exactly what `resolveInstance` needs: the on-chain rarity value, the
 * vendor's resolved `computedMetadataId` (absent only for a token the
 * fixture deliberately captured in the on-chain-tokenURI-fallback shape,
 * for round-trip coverage of that path too), and its resolved metadata.
 */
export const ResolvedTokenMetadataFixtureSchema = z.object({
  name: z.string().optional(),
  imageUrl: z.string().optional(),
  /** `{key, value}[]` — the same shape the bulk `all-metadata` catalog's
   * `traits` field uses (verified identical on the per-token/owner-
   * listing `metadata.traits` shape). Empty for a sparse design. */
  traits: z.array(z.object({ key: z.string().min(1), value: z.string() })),
  wear: z.string().optional(),
  foil: z.string().optional(),
});

export const TokenSampleSchema = z.object({
  tokenId: z.string().min(1),
  /** The on-chain rarity value (0-5; never observed as 0 in a committed
   * fixture — `sampleTokens.ts` only ever records an OPENED token). */
  rarityOnChain: z.number().int().nonnegative(),
  /** Absent only for a fixture deliberately capturing the on-chain-
   * tokenURI-fallback path (no vendor-resolved identity available). */
  computedMetadataId: z.string().min(1).optional(),
  metadata: ResolvedTokenMetadataFixtureSchema,
});

export const TokenSampleFileSchema = z.object({
  collectionSlug: z.string().min(1),
  contractAddress: z.string().min(1),
  chainId: z.literal(8453),
  samples: z.array(TokenSampleSchema),
});

export type ResolvedTokenMetadataFixture = z.infer<
  typeof ResolvedTokenMetadataFixtureSchema
>;
export type TokenSample = z.infer<typeof TokenSampleSchema>;
export type TokenSampleFile = z.infer<typeof TokenSampleFileSchema>;

export function parseTokenSampleFile(data: unknown): TokenSampleFile {
  return TokenSampleFileSchema.parse(data);
}
