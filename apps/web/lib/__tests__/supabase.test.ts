import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression coverage for finding 2: `lib/supabase.ts` used to construct
 * its client at MODULE SCOPE, which threw immediately if the relevant env
 * vars were missing (`createClient` validates the URL synchronously).
 * `next build` collects `app/api/leaderboard/route.ts` (which imports
 * this module) even though nothing at build time actually needs a
 * working Supabase client — only a real request to that route does. The
 * fix defers client construction to first CALL, not import; these tests
 * assert import never throws, and that the throw (when it happens at
 * all) only happens once `getSupabase()` is actually invoked without the
 * required env.
 *
 * Phase 6: `getSupabaseAdmin()` (service-role key) is gone from this
 * module entirely — apps/web has no legitimate reason to hold a
 * service-role key anymore (see `lib/supabase.ts`'s doc comment); the
 * match server is the only Supabase writer now.
 */

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.resetModules();
});

describe("lib/supabase.ts", () => {
  it("importing the module never throws, even with no Supabase env vars set at all", async () => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    await expect(import("../supabase")).resolves.toBeDefined();
  });

  it("getSupabase() throws a clear, actionable error at CALL time when env is missing", async () => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    const mod = await import("../supabase");
    expect(() => mod.getSupabase()).toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
  });

  it("returns a working client once env vars are present, and caches it across calls", async () => {
    process.env = {
      ...ORIGINAL_ENV,
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
    };

    const mod = await import("../supabase");
    const client1 = mod.getSupabase();
    const client2 = mod.getSupabase();
    expect(client1).toBe(client2);
  });

  it("does not export a service-role admin client", async () => {
    const mod = await import("../supabase");
    expect((mod as Record<string, unknown>).getSupabaseAdmin).toBeUndefined();
  });
});
