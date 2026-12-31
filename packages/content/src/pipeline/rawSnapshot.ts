import { z } from "zod";

/**
 * The committed shape of `packages/content/raw/<slug>.json` — a
 * point-in-time snapshot of one collection's card DESIGNS (not
 * individual tokens), gathered by the top-level `pipeline/ingest.ts` Node
 * script (real network I/O; excluded from this package's `tsconfig.json`
 * `include`, same as `packages/ai/sim/cli.ts`) and consumed by the PURE
 * `buildContent` below.
 *
 * REWRITTEN (finding #1, verified against the live Wield API): this used
 * to model an on-chain TOKEN sample (`tokenId` + a raw `attributes`
 * array shaped like a tokenURI's JSON, gathered by scanning `tokenId`
 * ranges and calling `getTokenRarity()`/`tokenURI()` on-chain) because an
 * earlier build of this pipeline believed no Wield bulk-metadata listing
 * endpoint existed. It does:
 * `GET https://build.wield.xyz/vibe/boosterbox/contractAddress/{address}/all-metadata`
 * (header `API-KEY: <key>`) returns HTTP 200 for all 7 registered
 * contracts and lists every card DESIGN directly — `id`, `name`,
 * `description`, `imageUrl`, `odds.rarity` (one of the 5 tiers),
 * `tokenRange` (mint-weight bucket, kept for provenance, not read by the
 * classifier), and creator `traits: {key, value}[]`. One response element
 * IS one design (no token-level scanning, no per-design collapsing of
 * many raw samples needed at the ingest layer — `buildContent.ts`'s own
 * design-key grouping still runs, defensively, in case the same design
 * ever appears twice in one response).
 *
 * Deliberately narrow, per the HARD RULE "strip anything that is not card
 * metadata; no owner addresses": `id`/`name`/`description`/`imageUrl`/
 * `rarity`/`tokenRange`/`traits` only. No owner address exists anywhere
 * in the all-metadata response to begin with (it's a design-level catalog
 * endpoint, not an ownership listing) — `chain/resolveOwnedInstances.ts`
 * (a completely separate code path, per-wallet, never persisted to
 * `raw/`) is the only place this package ever reads ownership.
 */

export const RawTraitSchema = z.object({
  key: z.string(),
  value: z.string(),
});

export const RawTokenRangeSchema = z.object({
  start: z.number(),
  end: z.number(),
  count: z.number(),
});

/**
 * One design row, trimmed to exactly the fields the classifier pipeline
 * needs. `id` is Wield's own design identifier (this package normalizes
 * whatever shape their API returns it in — today a MongoDB ObjectId's
 * 24-hex-char string form, computed by `pipeline/ingest.ts` from the raw
 * `{buffer: {"0":n, ..., "11":n}}` shape the live endpoint actually
 * returns for `id` — into a plain string here, so nothing downstream of
 * this schema needs to know Wield uses Mongo under the hood) — used only
 * for deterministic tie-breaking when more than one raw row collapses to
 * the same computed design key (`buildContent.ts`'s
 * `compareRawDesignIds`), never surfaced to a player.
 */
export const RawDesignSampleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  imageUrl: z.string().optional(),
  /** Raw `odds.rarity` string exactly as Wield returns it (e.g.
   * `"Mythic"`) — mapped through the same `RARITY_BY_STRING` table every
   * other rarity source in this package uses via
   * `classifier/normalize.ts`'s synthetic-attribute adapter in
   * `buildContent.ts`, not re-implemented here. */
  rarity: z.string().min(1),
  tokenRange: RawTokenRangeSchema.optional(),
  traits: z.array(RawTraitSchema),
});

export const RawSnapshotSchema = z.object({
  collectionSlug: z.string().min(1),
  contractAddress: z.string().min(1),
  chainId: z.literal(8453),
  /** `"live"` = a real `pipeline/ingest.ts` run against Wield's
   * all-metadata (design catalog) endpoint; `"observed"` = a real
   * `pipeline/scanTokens.ts` (`content:scan-tokens`) run recording
   * designs seen live on real minted tokens, `raw/observed/<slug>.json`
   * — Phase 2c's fix for the catalog-republish gap (see
   * `pipeline/buildContent.ts`'s header comment); `"fixture"` = committed
   * fixture data used only when the key is missing or the endpoint is
   * unreachable (per the HARD RULE fallback). Recorded so
   * `build.ts`/`STATE.md` can report which collections were classified
   * from real data vs a fixture without guessing from file provenance. */
  source: z.enum(["live", "observed", "fixture"]),
  samples: z.array(RawDesignSampleSchema),
});

export type RawTrait = z.infer<typeof RawTraitSchema>;
export type RawTokenRange = z.infer<typeof RawTokenRangeSchema>;
export type RawDesignSample = z.infer<typeof RawDesignSampleSchema>;
export type RawSnapshot = z.infer<typeof RawSnapshotSchema>;

export function parseRawSnapshot(data: unknown): RawSnapshot {
  return RawSnapshotSchema.parse(data);
}
