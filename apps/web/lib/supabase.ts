import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * A LAZY, request-time-only Supabase client — the anon key ONLY.
 *
 * Phase 6: apps/web has no service-role Supabase access at all anymore.
 * The old `getSupabaseAdmin()` (service role key) existed only for the
 * client-writable `app/api/matches/route.ts` POST, which is deleted —
 * see STATE.md's Phase 6 section: the match server (`apps/match`'s
 * `MatchRoom` Durable Object, via `src/persistence/supabaseWriter.ts`) is
 * now the ONLY writer of match results, using its own service-role key
 * that never touches this Next.js app. apps/web's one remaining Supabase
 * consumer (`app/api/leaderboard/route.ts`) only ever needs to READ the
 * public `gom_leaderboard` view, which RLS makes safe with the anon key
 * alone — so there is no legitimate reason for a service-role key to
 * exist in this app's environment at all, and removing `getSupabaseAdmin`
 * here means one fewer place a leaked/misconfigured secret could matter.
 *
 * This module used to construct its client at MODULE SCOPE
 * (`export const supabase = createClient(...)`), which throws immediately
 * if the relevant env vars are missing (`createClient` validates the URL
 * synchronously). That's fine at real runtime, where env is always
 * present — but `next build` COLLECTS every route module to determine its
 * runtime characteristics, including `app/api/leaderboard/route.ts`,
 * which imports this file. That made module-scope construction run
 * DURING THE BUILD ITSELF, so `pnpm --filter @gom/web build` hard-failed
 * without Supabase env vars even though the leaderboard is the only
 * feature that actually needs them — nothing else in the app touches
 * Supabase.
 *
 * `getSupabase()` defers client construction until a route handler
 * actually calls it, and throws a clear, actionable error AT THAT POINT
 * if the env is missing — never at import/build time. See README.md's
 * "Environment variables" section for which vars gate which feature.
 */

let cachedClient: SupabaseClient | null = null;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is required for Supabase-backed features (the leaderboard). ` +
        "Set it in apps/web's environment — see README.md's Environment " +
        "variables section. Build and gameplay work fine without it; " +
        "only /api/leaderboard needs it.",
    );
  }
  return value;
}

/** Browser-and-server-safe client (anon key — safe by design, RLS is
 * what actually protects data). Constructed on first call, cached after. */
export function getSupabase(): SupabaseClient {
  if (!cachedClient) {
    cachedClient = createClient(
      requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
      requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    );
  }
  return cachedClient;
}
