import type { KnownAbsentEntry } from "./roundTrip";

/**
 * The round-trip gate's reviewed, permanent whitelist of committed real
 * token samples with NO safe resolution — shared by BOTH
 * `__tests__/roundTrip.test.ts` and the top-level `pipeline/verify.ts`
 * CLI script (`content:verify`) so the two never drift apart. Per the
 * round-trip gate's own hard rule, an entry here is never a silent skip:
 * `verifyRoundTrip` independently re-verifies each one really IS
 * unresolved on every run, so a future re-ingest that happens to restore
 * a match surfaces as an issue (a stale whitelist entry) rather than
 * quietly staying listed forever.
 *
 * Both current entries were verified directly, not assumed: neither
 * token's own live image exists ANYWHERE in the current `vibe-most-wanted`
 * raw design catalog (checked by substring-searching every raw design's
 * `imageUrl` for each token's own image UUID). `vibe-most-wanted` is a
 * RICH collection, so per `resolveInstance`'s own documented, evidence-
 * based design there is no safe fallback for a rich collection with no
 * image match — this is the "mutable tokenURIs" risk the plan already
 * names ("a design's image can rotate on the vendor's side after mint"),
 * caught live during this fix's own `content:sample-tokens` run, not a
 * defect introduced by it.
 */
export const KNOWN_ABSENT_TOKEN_SAMPLES: KnownAbsentEntry[] = [
  {
    collectionSlug: "vibe-most-wanted",
    tokenId: "5958",
    reason:
      "live token's image (uuid c0e67dfa-...) is not present in the current vibe-most-wanted raw design catalog — vendor-side image rotation after mint; rich collection, no safe fallback",
  },
  {
    collectionSlug: "vibe-most-wanted",
    tokenId: "8192",
    reason:
      "live token's image (uuid 972c7568-...) is not present in the current vibe-most-wanted raw design catalog — vendor-side image rotation after mint; rich collection, no safe fallback",
  },
];
