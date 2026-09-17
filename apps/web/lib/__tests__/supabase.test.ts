import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression coverage for finding 2: `lib/supabase.ts` used to construct
 * both clients at MODULE SCOPE, which threw immediately if the relevant
 * env vars were missing (`createClient` validates the URL synchronously).
 * `next build` collects `app/api/matches/route.ts` (which imports this
 * module) even though nothing at build time actually needs a working
 * Supabase client — only a real request to that route does. The fix
 * defers client construction to first CALL, not import; these tests
 * assert import never throws, and that the throw (when it happens at all)
 * only happens once a getter is actually invoked without the required env.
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
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    await expect(import("../supabase")).resolves.toBeDefined();
  });

  it("getSupabaseAdmin() throws a clear, actionable error at CALL time when env is missing", async () => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const mod = await import("../supabase");
    expect(() => mod.getSupabaseAdmin()).toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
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
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    };

    const mod = await import("../supabase");
    const admin1 = mod.getSupabaseAdmin();
    const admin2 = mod.getSupabaseAdmin();
    expect(admin1).toBe(admin2);
  });
});
