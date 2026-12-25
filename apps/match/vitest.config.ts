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
  },
});
