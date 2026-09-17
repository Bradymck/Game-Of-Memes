import { z } from "zod";

/**
 * The committed shape of `packages/content/raw/tokens/<slug>.json` — the
 * ROUND-TRIP GATE's fixture data (mandatory, permanent per the review
 * findings): a handful of REAL, live tokenURI JSON blobs per collection,
 * fetched once by `pipeline/sampleTokens.ts` (`content:sample-tokens`,
 * public endpoint, no API key needed) and committed so `__tests__/
 * roundTrip.test.ts` and `content:verify` can both replay `resolveInstance`
 * against real data without a network call on every test run.
 *
 * Deliberately narrow, same posture as `rawSnapshot.ts`'s design
 * snapshots: exactly the metadata JSON a real tokenURI returns, keyed by
 * `tokenId` — no owner address (this is a per-TOKEN metadata endpoint, not
 * an ownership listing; VibeMarket tokenURI responses never carry an
 * owner field at all).
 */
export const TokenSampleSchema = z.object({
  tokenId: z.string().min(1),
  /** The raw tokenURI JSON exactly as fetched — validated only as "is an
   * object" here; `resolveInstance`'s own normalization handles anything
   * malformed/unexpected inside it. */
  metadata: z.record(z.string(), z.unknown()),
});

export const TokenSampleFileSchema = z.object({
  collectionSlug: z.string().min(1),
  contractAddress: z.string().min(1),
  chainId: z.literal(8453),
  samples: z.array(TokenSampleSchema),
});

export type TokenSample = z.infer<typeof TokenSampleSchema>;
export type TokenSampleFile = z.infer<typeof TokenSampleFileSchema>;

export function parseTokenSampleFile(data: unknown): TokenSampleFile {
  return TokenSampleFileSchema.parse(data);
}
