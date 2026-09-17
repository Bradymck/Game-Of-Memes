/**
 * A simple token bucket, keyed by an arbitrary caller-chosen string.
 *
 * HISTORY / CURRENT USE (finding 9): this used to be held in the Worker
 * ISOLATE's own memory and gate `index.ts`'s lobby HTTP routes and the WS
 * upgrade directly — documented there as a v0 limitation (an isolate is
 * not a singleton; Cloudflare may run many concurrently, each with its own
 * `Map`, silently resetting on eviction; not a global limit). That usage
 * has been REPLACED by `durable/RateLimiter.ts`, a small Durable Object
 * that makes the same token-bucket algorithm authoritative per key
 * regardless of which isolate handles a request.
 *
 * This class itself is NOT deleted: `durable/MatchRoom.ts` now uses it for
 * finding 6's PER-SEAT in-DO message rate limit, where "per single
 * authoritative instance" is exactly correct (there is only ever one
 * `MatchRoom` for a given match, so no isolate-multiplicity problem
 * exists there) — a Durable-Object-backed limiter would be pure overhead
 * for that case.
 */

export interface TokenBucketOptions {
  /** Max tokens the bucket can hold (also the burst size). */
  capacity: number;
  /** Tokens refilled per second. */
  refillPerSecond: number;
}

interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, BucketState>();

  constructor(private readonly options: TokenBucketOptions) {}

  /** Returns `true` iff a token was available and consumed. Pure
   * bookkeeping — never throws, never awaits, so a call site can gate a
   * request without any extra async plumbing. */
  tryConsume(key: string, nowMs: number = Date.now()): boolean {
    const state = this.buckets.get(key) ?? {
      tokens: this.options.capacity,
      lastRefillMs: nowMs,
    };

    const elapsedSeconds = Math.max(0, (nowMs - state.lastRefillMs) / 1000);
    const refilled = Math.min(
      this.options.capacity,
      state.tokens + elapsedSeconds * this.options.refillPerSecond,
    );

    if (refilled < 1) {
      this.buckets.set(key, { tokens: refilled, lastRefillMs: nowMs });
      return false;
    }

    this.buckets.set(key, { tokens: refilled - 1, lastRefillMs: nowMs });
    return true;
  }

  /** Test/introspection only — not used by request-handling code. */
  peek(key: string): number {
    return this.buckets.get(key)?.tokens ?? this.options.capacity;
  }
}
