import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * LAZY, request-time-only Supabase clients.
 *
 * This module used to construct both clients at MODULE SCOPE
 * (`export const supabase = createClient(...)`), which throws immediately
 * if the relevant env vars are missing (`createClient` validates the URL
 * synchronously). That's fine at real runtime, where env is always
 * present — but `next build` COLLECTS every route module to determine its
 * runtime characteristics, including `app/api/matches/route.ts`, which
 * imports this file. That made module-scope construction run DURING THE
 * BUILD ITSELF, so `pnpm --filter @gom/web build` hard-failed without
 * Supabase env vars even though match history is the only feature that
 * actually needs them — nothing else in the app touches Supabase.
 *
 * Both getters below defer client construction until a route handler
 * actually calls one, and throw a clear, actionable error AT THAT POINT
 * if the env is missing — never at import/build time. See README.md's
 * "Environment variables" section for which vars gate which feature.
 */

let cachedClient: SupabaseClient | null = null;
let cachedAdmin: SupabaseClient | null = null;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is required for Supabase-backed features (match history). ` +
        "Set it in apps/web/.env — see README.md's Environment variables section. " +
        "Build and gameplay work fine without it; only /api/matches needs it.",
    );
  }
  return value;
}

/** Browser-safe client (anon key). Constructed on first call, cached after. */
export function getSupabase(): SupabaseClient {
  if (!cachedClient) {
    cachedClient = createClient(
      requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
      requireEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    );
  }
  return cachedClient;
}

/** Server-only client (service role key, no session persistence). Only
 * ever call this from server code (route handlers, etc.) — same
 * requirement the module-scope version this replaces already had, just
 * now enforced by when the service role key is actually read rather than
 * by convention alone. */
export function getSupabaseAdmin(): SupabaseClient {
  if (!cachedAdmin) {
    cachedAdmin = createClient(
      requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
      requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
      { auth: { persistSession: false } },
    );
  }
  return cachedAdmin;
}
