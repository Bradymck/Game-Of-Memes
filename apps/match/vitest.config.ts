import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

/**
 * Runs `__tests__/**` inside the actual Workers runtime (via Miniflare),
 * not Node — `cloudflareTest` wires the pool up from this package's own
 * `wrangler.toml` (bindings, Durable Object classes, compatibility date),
 * so tests get the SAME `MATCH_ROOM`/`LOBBY` bindings, hibernatable
 * WebSockets, and SQLite-backed storage a real `wrangler dev` run would.
 * Local-only: nothing here talks to Cloudflare's API or needs `wrangler
 * login` — Miniflare simulates the runtime entirely in-process.
 */
// Test-only constants, never real secrets, per the HARD RULE that this
// stage never reads/writes `.env`/`.dev.vars`: a fresh checkout has no
// `.dev.vars` file (it's gitignored), so CI's `pnpm -r test` must not
// depend on one existing. `wrangler.toml` intentionally declares neither
// var so no value — placeholder or real — ever lands in committed
// config; these two bindings exist ONLY inside the test pool.
const TEST_BINDINGS = {
  TICKET_HMAC_SECRET: "test-only-ticket-secret-never-used-outside-vitest",
  IDENTITY_HMAC_SECRET: "test-only-identity-secret-never-used-outside-vitest",
  ALLOWED_ORIGINS: "http://localhost:3000",
  // Phase 2c: `resolvePending.ts`'s deps — never a real key/URL. Tests
  // that actually exercise a pending-card verification path inject fakes
  // for `chain`/`vendorFetch` directly rather than letting these real
  // (non-functional in-test) values be reached at all.
  WIELD_API_KEY: "test-only-wield-key-never-used-outside-vitest",
  GOM_BASE_RPC_URL: "",
};

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: { bindings: TEST_BINDINGS },
    }),
  ],
  test: {
    include: ["__tests__/**/*.test.ts"],
    // Phase 2c: bundling `viem` (`content/chainReader.ts`,
    // `resolvePending.ts`'s on-chain verification) into this worker
    // script measurably raised its Miniflare cold-start/transform time
    // (verified: every one of a handful of otherwise-unrelated tests —
    // rate limiting, deadlines, cross-package identity — started timing
    // out at the previous 5s default the moment `viem` entered the
    // dependency graph, with no logic change of their own). This is
    // real Workers-runtime startup overhead, not a hang — a generous
    // bump keeps the suite reliably green without masking an actual
    // stuck request (a genuinely hung test still fails, just later).
    testTimeout: 20_000,
  },
});
