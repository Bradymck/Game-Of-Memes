import type { Lobby } from "./durable/Lobby";
import type { MatchRoom } from "./durable/MatchRoom";
import type { RateLimiter } from "./durable/RateLimiter";

/**
 * Worker bindings, per `wrangler.toml`. `TICKET_HMAC_SECRET`/
 * `IDENTITY_HMAC_SECRET`/`ALLOWED_ORIGINS`/`ALLOW_NO_ORIGIN` come from
 * `.dev.vars` locally (see `.dev.vars.example`) and would be real Worker
 * secrets/vars in any deployed environment — stage 4a never deploys, so
 * this repo has no such environment.
 */
export interface Env {
  MATCH_ROOM: DurableObjectNamespace<MatchRoom>;
  LOBBY: DurableObjectNamespace<Lobby>;
  /** Finding 9: the authoritative per-key rate limiter, replacing the
   * per-isolate in-memory buckets for every lobby HTTP route and the
   * match WebSocket upgrade. */
  RATE_LIMITER: DurableObjectNamespace<RateLimiter>;
  TICKET_HMAC_SECRET: string;
  /** Finding 1: HMAC signing key for identity tokens
   * (`src/auth/identity.ts`) — deliberately a SEPARATE secret from
   * `TICKET_HMAC_SECRET`. Domain separation (the `aud` claim) already
   * stops one token kind from being accepted as the other even if both
   * were signed with the same key, but using distinct keys means a leak
   * of one secret doesn't also let an attacker forge the other kind of
   * token from scratch. */
  IDENTITY_HMAC_SECRET: string;
  ALLOWED_ORIGINS: string;
  /** Finding 11: when `ALLOWED_ORIGINS` is configured, an Origin header
   * is normally REQUIRED (not just checked-if-present) on the WS upgrade
   * and lobby routes. Setting this to `"true"` opts back into the old
   * "missing Origin is allowed" behavior — for local dev tooling (e.g.
   * `curl`, a native app WebView) that legitimately sends no Origin at
   * all. Never set in anything resembling a production environment. */
  ALLOW_NO_ORIGIN?: string;
  /**
   * Phase 2c: the vendor API key `resolvePending.ts`'s
   * `content/wieldClient.ts` sends as the `API-KEY` header to the
   * boosterbox resolved-design endpoint — server-only Worker secret,
   * never logged/echoed. Same key as `packages/content`'s
   * `WIELD_API_KEY` env var and `apps/web`'s `getWieldApiKey()`; see
   * `apps/match/README.md`'s secrets table for how it's provisioned
   * locally (`.dev.vars`) vs. deployed (`wrangler secret put`).
   */
  WIELD_API_KEY: string;
  /**
   * Phase 2c: optional Base RPC endpoint `resolvePending.ts`'s
   * `content/chainReader.ts` reads on-chain ownership/rarity through —
   * falls back to Base's public RPC (`https://mainnet.base.org`) when
   * unset, same posture `apps/web/lib/server/chainReader.ts` already
   * documents. An Alchemy (or similar) key-bearing URL here avoids the
   * public RPC's rate limits under real match-server load.
   */
  GOM_BASE_RPC_URL?: string;
  /** Phase 6 (`src/persistence/supabaseWriter.ts`): the dedicated Game of
   * Memes Supabase project's REST URL
   * (`https://<ref>.supabase.co`) — never the old shared project. Both
   * this and `SUPABASE_SERVICE_ROLE_KEY` are OPTIONAL: unset means match
   * persistence is a no-op (see `supabaseWriterConfigFromEnv`'s doc
   * comment) — the game itself never depends on either being set. */
  SUPABASE_URL?: string;
  /** Phase 6: the dedicated project's service role key. Server-only,
   * bypasses RLS by design — this is the only credential in this repo
   * allowed to write `gom_matches`/`gom_match_events`/
   * `gom_match_commands`. Read from Keychain (`gom-dedicated-supabase-
   * service-role-key`) into `.dev.vars`/a real Worker secret; NEVER
   * committed, never logged. */
  SUPABASE_SERVICE_ROLE_KEY?: string;
}
