import type { Env } from "./env";

/**
 * Calls the authoritative `RateLimiter` Durable Object for `key` (finding
 * 9). One DO instance per distinct key (`idFromName(key)`), so the limit
 * is enforced globally for that key regardless of which Worker
 * isolate/colo handled the request.
 *
 * Extracted out of `index.ts` (review finding #7, MINOR) so `Lobby.ts`
 * can reuse the SAME authoritative rate limiter for a new per-identity
 * vendor-fetch budget (`resolvePending.ts`'s `VendorBudgetCheck`) instead
 * of hand-rolling a second implementation — `index.ts`'s every other
 * call site (lobby-create/join/ready/get, the WS upgrade) is otherwise
 * unchanged, just importing from here now.
 */
export async function checkRateLimit(
  env: Env,
  key: string,
  budget: { capacity: number; refillPerSecond: number },
): Promise<boolean> {
  const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(key));
  const res = await stub.fetch(
    `http://rate-limiter/consume?capacity=${budget.capacity}&refillPerSecond=${budget.refillPerSecond}`,
    { method: "POST" },
  );
  const body = (await res.json()) as { allowed: boolean };
  return body.allowed;
}
