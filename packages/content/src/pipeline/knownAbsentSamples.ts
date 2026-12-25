import type { KnownAbsentEntry } from "./roundTrip";

/**
 * The round-trip gate's reviewed, permanent whitelist — shared by BOTH
 * `__tests__/roundTrip.test.ts` and the top-level `pipeline/verify.ts`
 * CLI script (`content:verify`) so the two never drift apart.
 *
 * NARROWED (finding #4(d)): this used to also carry two `vibe-most-
 * wanted` tokens whose live image wasn't present in the raw design
 * catalog at the time — a real gap, but the WRONG kind for a permanent,
 * hand-maintained list: re-running `content:ingest` (finding #4(a)) can
 * always change whether a given token's design has since been cataloged,
 * so a fixed allowlist either goes stale (a re-ingest resolves it, and
 * `verifyRoundTrip` correctly flags the now-stale entry) or has to be
 * re-curated by hand after every re-ingest. That case now falls under
 * `pipeline/roundTrip.ts`'s per-collection MISS-RATE CEILING instead —
 * routine, expected, self-correcting as coverage improves, never
 * requiring a code change.
 *
 * This list is reserved for the narrower, rarer case the ceiling can't
 * cover: a design CONFIRMED PERMANENTLY RETIRED (verified with the
 * vendor/on real data to never mint again, not merely "missing as of
 * this snapshot") — worth naming explicitly, with a reason, rather than
 * silently absorbed into a miss-rate percentage. Empty today: no design
 * across any of the 7 registered collections has been verified retired.
 * Per the round-trip gate's own hard rule, an entry here is never a
 * silent skip — `verifyRoundTrip` independently re-verifies each one
 * really IS unresolved on every run, so a stale entry (the design gets
 * un-retired/re-ingested) surfaces as an issue rather than quietly
 * staying listed forever.
 */
export const KNOWN_ABSENT_TOKEN_SAMPLES: KnownAbsentEntry[] = [];
