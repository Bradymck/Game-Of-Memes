/**
 * A simple per-IP token bucket, held in the Worker isolate's own memory —
 * NOT Durable Object storage, NOT KV, NOT Cloudflare Rate Limiting
 * bindings. Per the plan: "a simple per-IP token bucket in the Worker for
 * lobby create/join/ticket paths (in-memory per isolate is acceptable for
 * v0; document the limitation)."
 *
 * LIMITATION (documented per the plan's own instruction, not fixed here):
 * a Worker isolate is not a singleton. Cloudflare may run many isolates
 * for this Worker concurrently across colos/CPUs, each with its OWN
 * `Map`, and an idle isolate can be evicted and a fresh one spun up at any
 * time, silently resetting its bucket. This bounds abuse from a single
 * client hitting a single isolate; it is not a global rate limit and must
 * not be relied on as the only defense before this Worker is ever
 * deployed publicly (a real deployment would move this to a Durable
 * Object or Cloudflare's Rate Limiting binding — explicitly out of scope
 * for stage 4a, which never deploys at all).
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
