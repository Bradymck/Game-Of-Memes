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

const CAPACITY = 10;
const REFILL_WINDOW_MS = 60_000; // full capacity refills over one minute
const REFILL_PER_MS = CAPACITY / REFILL_WINDOW_MS;

/** Bounds `buckets`' own memory: an attacker cycling through IPs can't
 * grow this map without limit forever between restarts. Evicted entries
 * simply start fresh at full capacity, same as a never-seen-before key. */
const MAX_TRACKED_KEYS = 10_000;

/**
 * Returns `true` (and consumes one token) if `key` is within its budget,
 * `false` if it should be rejected with 429. `now` is injectable for
 * deterministic tests — never reads `Date.now()` more than once per call.
 */
export function checkRateLimit(key: string, now: number = Date.now()): boolean {
  let bucket = buckets.get(key);
  if (!bucket) {
    if (buckets.size >= MAX_TRACKED_KEYS) {
      // Cheap, approximate eviction: clear everything rather than tracking
      // real LRU order — acceptable for a best-effort, documented-as-
      // limited guard, not the authoritative limiter.
      buckets.clear();
    }
    bucket = { tokens: CAPACITY, lastRefillMs: now };
    buckets.set(key, bucket);
  }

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
