/**
 * Simple per-IP in-memory token bucket for `POST /api/lobby/identity` —
 * deliberately NOT the authoritative, Durable-Object-backed limiter
 * `apps/match`'s `RateLimiter` DO implements (that one is a genuinely
 * global, per-key limit across every Worker isolate; see that file's own
 * doc comment). This one lives in a single Next.js server process's
 * memory, so it is a real limitation, documented rather than hidden:
 *
 * - Resets to full capacity on every redeploy/restart.
 * - NOT shared across multiple serverless instances/regions — a caller
 *   spread across several cold-started instances gets one bucket PER
 *   instance, not one global bucket.
 *
 * Good enough for stage 4b1 (a dev-flagged, low-traffic route minting
 * short-TTL tokens); a production rollout should move this to the same
 * kind of durable, shared store `apps/match`'s limiter uses (e.g. a
 * Vercel KV/Upstash-backed bucket), not scale this module up.
 */

interface Bucket {
  tokens: number;
  lastRefillMs: number;
}

const buckets = new Map<string, Bucket>();

/** Stage 4d: bumped from 10 — a single shared loopback IP legitimately
 * mints several guest identities per `e2e/online-match.spec.ts` run (two
 * players, times however many test cases in the file, times a retry on a
 * failure) well within a single 60s window; 10 was tight enough to
 * false-positive on the suite's own traffic, not an attacker's. This
 * route is dev-only regardless of capacity (finding 4: gated behind
 * `PVP_DEV_GUESTS` AND `NODE_ENV !== "production"`), so a higher ceiling
 * here is a test-friendliness tweak, not a production security loosening. */
export const CAPACITY = 30;
const REFILL_WINDOW_MS = 60_000; // full capacity refills over one minute
const REFILL_PER_MS = CAPACITY / REFILL_WINDOW_MS;

/** Bounds `buckets`' own memory: an attacker cycling through IPs can't
 * grow this map without limit forever between restarts. Evicted entries
 * simply start fresh at full capacity, same as a never-seen-before key. */
export const MAX_TRACKED_KEYS = 10_000;

/**
 * Returns `true` (and consumes one token) if `key` is within its budget,
 * `false` if it should be rejected with 429. `now` is injectable for
 * deterministic tests — never reads `Date.now()` more than once per call.
 *
 * Finding 5: eviction at capacity removes only the single OLDEST
 * (least-recently-used) entry, never every tracked key at once — clearing
 * the whole map on one new key at capacity used to reset EVERY caller's
 * budget back to full simultaneously, a free rate-limit reset an attacker
 * could trigger on demand just by cycling through `MAX_TRACKED_KEYS`
 * distinct keys once. A plain JS `Map` iterates in INSERTION order, so
 * this is implemented as a standard Map-based LRU: every touched key is
 * deleted and re-inserted (moving it to the end/most-recently-used
 * position), making `buckets.keys().next()` always the true
 * least-recently-used entry to evict.
 */
export function checkRateLimit(key: string, now: number = Date.now()): boolean {
  let bucket = buckets.get(key);
  if (bucket) {
    buckets.delete(key); // re-inserted below to mark it most-recently-used
  } else {
    if (buckets.size >= MAX_TRACKED_KEYS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) buckets.delete(oldestKey);
    }
    bucket = { tokens: CAPACITY, lastRefillMs: now };
  }
  buckets.set(key, bucket);

  const elapsed = Math.max(0, now - bucket.lastRefillMs);
  bucket.tokens = Math.min(CAPACITY, bucket.tokens + elapsed * REFILL_PER_MS);
  bucket.lastRefillMs = now;

  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

/** Test-only: clears every tracked bucket so tests don't leak state into
 * each other via this module's shared `Map`. */
export function resetRateLimitStateForTests(): void {
  buckets.clear();
}
