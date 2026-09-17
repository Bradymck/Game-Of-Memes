import { z } from "zod";

/**
 * The committed shape of `packages/content/raw/<slug>.json` — a
 * point-in-time sample of one collection's on-chain token metadata,
 * gathered by the top-level `pipeline/ingest.ts` Node script (real
 * network I/O; excluded from this package's `tsconfig.json` `include`,
 * same as `packages/ai/sim/cli.ts`) and consumed by the PURE
 * `buildContent` below.
 *
 * Deliberately narrow: `tokenId` + `name`/`image`/`attributes` only — NO
 * owner address anywhere (per the HARD RULE "strip anything that is not
 * card metadata; no owner addresses" — ingest samples by scanning
 * tokenId ranges for `getTokenRarity() > 0`, never by wallet, so there
 * never is an owner in this data to begin with).
 */
export const RawTokenSampleSchema = z.object({
  tokenId: z.string().min(1),
  name: z.string().optional(),
  image: z.string().optional(),
  attributes: z.array(z.record(z.string(), z.unknown())),
});

export const RawSnapshotSchema = z.object({
  collectionSlug: z.string().min(1),
  contractAddress: z.string().min(1),
  chainId: z.literal(8453),
  /** `"live"` = real on-chain ingest via `pipeline/ingest.ts`; `"fixture"`
   * = committed fixture data used when the network/API key was
   * unavailable at ingest time (per the HARD RULE fallback). Recorded so
   * `build.ts`/`STATE.md` can report which collections were classified
   * from real data vs a fixture without guessing from file provenance. */
  source: z.enum(["live", "fixture"]),
  samples: z.array(RawTokenSampleSchema),
});

export type RawTokenSample = z.infer<typeof RawTokenSampleSchema>;
export type RawSnapshot = z.infer<typeof RawSnapshotSchema>;

export function parseRawSnapshot(data: unknown): RawSnapshot {
  return RawSnapshotSchema.parse(data);
}
