import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";

interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

/**
 * A tiny, authoritative token-bucket Durable Object (finding 9). One
 * instance per rate-limit KEY (`env.RATE_LIMITER.idFromName(key)` — a
 * per-IP or per-identity string chosen by the caller, e.g.
 * `"lobby-get:203.0.113.4"`), so the limit is enforced globally for that
 * key regardless of which Worker isolate/colo handled the request — unlike
 * the in-memory `TokenBucketLimiter` (`../rateLimit.ts`) this REPLACES for
 * every lobby HTTP route and the match WebSocket upgrade (finding 9's own
 * wording: "GET /lobby/:code has no rate limit, and in-memory buckets are
 * per-isolate... implement a small RateLimiter Durable Object... used by
 * all lobby routes and the upgrade, replacing the in-memory buckets").
 *
 * `../rateLimit.ts`'s `TokenBucketLimiter` is NOT deleted — it's still the
 * right tool for `MatchRoom`'s PER-SEAT in-DO message rate limit (finding
 * 6), where "per single authoritative instance" is exactly correct rather
 * than a limitation, since there is only ever one `MatchRoom` for a given
 * match.
 */
export class RateLimiter extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/consume" || request.method !== "POST") {
      return new Response("not found", { status: 404 });
    }

    const capacity = Number(url.searchParams.get("capacity") ?? "20");
    const refillPerSecond = Number(
      url.searchParams.get("refillPerSecond") ?? "1",
    );
    const now = Date.now();

    const stored = await this.ctx.storage.get<BucketState>("bucket");
    const state = stored ?? { tokens: capacity, lastRefillMs: now };
    const elapsedSeconds = Math.max(0, (now - state.lastRefillMs) / 1000);
    const refilled = Math.min(
      capacity,
      state.tokens + elapsedSeconds * refillPerSecond,
    );
    const allowed = refilled >= 1;
    const next: BucketState = allowed
      ? { tokens: refilled - 1, lastRefillMs: now }
      : { tokens: refilled, lastRefillMs: now };
    await this.ctx.storage.put("bucket", next);

    return new Response(JSON.stringify({ allowed }), {
      headers: { "content-type": "application/json" },
    });
  }
}
