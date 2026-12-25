import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // Small safety margin for ordinary timing races — not load-bearing for
  // the dev-server-only flake described below, which the production
  // `webServer.command` below eliminates at the root instead of retrying
  // around it.
  retries: 1,
  // The real engine drives AI turns through timed client-side animations
  // (attack/damage/death holds — see lib/animationQueue.ts), which can add
  // several real seconds to a turn the old fixed-800ms-then-2000ms AI mock
  // never needed; bumped from 30s so those tests aren't flaky on CI.
  timeout: 60000,
  use: {
    baseURL: "http://localhost:3111",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  webServer: {
    // Production build, not `next dev --turbopack`: a cold dev process
    // compiles modules on demand as code paths first execute, and React
    // Fast Refresh has no surgical hot-reload for a plain (non-component)
    // module — `lib/localMatch.ts`/`lib/animationQueue.ts` aren't
    // components — so it remounts the whole tree instead the first time
    // one finishes compiling mid-interaction, discarding an in-progress
    // local match. Confirmed via a scripted repro (a window-exposed AI
    // decision log showed 3-4 independent `createLocalMatch` generations
    // during one page session, one arriving after a test had already
    // confirmed mulligan on an earlier generation) that this is a
    // `next dev`-only artifact, not an engine or animation-queue bug: the
    // identical `createLocalMatch`/`submit` flow run 500x directly (no
    // browser) never got stuck. A production build has no HMR at all, so
    // the class of bug cannot occur here; `pnpm --filter @gom/web build`
    // is already a required gate, so this just reuses it instead of
    // separately mitigating a dev-only artifact with retries/warmup.
    //
    // A DEDICATED port (3111, not Next's default 3000) so a stray `next
    // dev` left running on 3000 from local work can never get silently
    // reused as "the production build" here — combined with
    // `reuseExistingServer: false`, this suite ALWAYS boots its own fresh
    // production server and never trusts whatever happens to already be
    // listening on a port. That combination (default port + reuse:true)
    // is exactly what let the dev-server-only flake above go undetected
    // for a while: a leftover dev server on 3000 satisfied Playwright's
    // "already running" check and got used in place of a production build.
    command: "npx next build && npx next start -p 3111",
    port: 3111,
    reuseExistingServer: false,
    // Needs enough headroom for a full `next build`, not just server boot.
    timeout: 180000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
