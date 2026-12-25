import { defineConfig, devices } from "@playwright/test";

/**
 * Stage 4b2: test-only HMAC secrets for the local `@gom/match` Worker this
 * suite's second `webServer` entry boots (see below) — NOT real secrets,
 * never used outside this config, regenerated per test run implicitly by
 * just being string literals checked into this file. `IDENTITY_HMAC_SECRET`
 * MUST equal `LOBBY_IDENTITY_SECRET` (the Next.js identity route's env var
 * — see `apps/match/README.md`'s "Identity token contract for stage 4b")
 * or every online-match test fails at the very first identity mint;
 * `TICKET_HMAC_SECRET` is domain-separated and only the Worker itself ever
 * needs it (`Lobby.ts` mints tickets, `MatchRoom.ts` verifies them).
 */
const TEST_IDENTITY_HMAC_SECRET =
  "e2e-test-identity-hmac-secret-never-used-outside-this-config";
const TEST_TICKET_HMAC_SECRET =
  "e2e-test-ticket-hmac-secret-never-used-outside-this-config";
// NOT 8787 (`apps/match/README.md`'s documented example port for manual
// `pnpm --filter @gom/match dev`): some developer machines already run an
// unrelated always-on service bound to 8787, so this suite's own
// `wrangler dev` instance uses a dedicated port instead of fighting that
// binding — exactly the same "never trust whatever's already listening"
// reasoning as `WEB_PORT` below being 3111, not Next's default 3000.
const MATCH_SERVER_PORT = 8799;
const MATCH_SERVER_URL = `http://127.0.0.1:${MATCH_SERVER_PORT}`;
const WEB_PORT = 3111;

/** `process.env`'s type allows `undefined` per key; Playwright's
 * `webServer.env` requires `Record<string, string>`. Both webServer
 * entries below spread the CALLER's environment (so whatever the caller
 * exported — `NEXT_PUBLIC_PRIVY_APP_ID`, `PATH`, etc. — reaches the child
 * process) and then layer a few explicit overrides on top; this just
 * narrows the spread to satisfy that type. */
function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/**
 * Phase 6 live verification only: forwards `SUPABASE_URL`/
 * `SUPABASE_SERVICE_ROLE_KEY` from THIS PROCESS's own env (never a
 * literal value in this file) as extra `wrangler dev --var` flags, so a
 * caller who exported real Keychain-sourced values before running `pnpm
 * test:e2e` gets a match server that actually persists to the dedicated
 * Supabase project. Returns an empty string (no flags at all) when
 * either is unset, which is every normal test run — this suite's own
 * gates never require a real Supabase project.
 */
function supabaseVars(): string {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return "";
  return ` --var SUPABASE_URL:${url} --var SUPABASE_SERVICE_ROLE_KEY:${key}`;
}

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // Stage 4b2: `fullyParallel: false` alone only serializes tests WITHIN
  // one spec file — Playwright still ran `e2e/game-board.spec.ts` and
  // `e2e/online-match.spec.ts` in two concurrent workers by default, both
  // hitting the SAME shared `webServer` pair above. The two-player online
  // suite's own timing (turn round trips, animation settle waits) is
  // sensitive to host CPU contention (see `e2e/game-board.spec.ts`'s own
  // comments on exactly this class of flake for the solo suite), so one
  // worker for the whole run removes cross-file interference as a flake
  // source entirely rather than padding timeouts around it.
  workers: 1,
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
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  // Stage 4b2: TWO servers for the full suite — the existing production
  // Next.js build (unchanged reasoning below) plus the local `@gom/match`
  // Worker `e2e/online-match.spec.ts` needs. Playwright starts every entry
  // in this array and waits for each one's own readiness check before
  // running any test.
  webServer: [
    {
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
      // Stage 4d re-confirmed this the hard way: switching this server to
      // `next dev` (chasing finding 4's `PVP_DEV_GUESTS` guest-minting
      // flag — see below) reproduced BOTH the exact HMR-remount flake on
      // 3 of the solo tests here AND a second, worse instability where the
      // SECOND+ sequential online match in one dev-server run got stuck
      // mid-mulligan. Both went away the moment this went back to a
      // production build — this server stays `next build && next start`.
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
      command: `npx next build && npx next start -p ${WEB_PORT}`,
      port: WEB_PORT,
      reuseExistingServer: false,
      // Needs enough headroom for a full `next build`, not just server boot.
      timeout: 180000,
      env: {
        ...definedEnv(process.env),
        // `NEXT_PUBLIC_*` vars are inlined by webpack at `next build` time,
        // not read at `next start` runtime — this build MUST have these
        // set for `e2e/online-match.spec.ts`'s "Play online (dev)" section
        // and its lobby/match routes to exist in the built output at all.
        // Harmless for the existing 9 local-only tests: they never
        // interact with the PVP section, so its presence is a no-op for
        // them. `NEXT_PUBLIC_PRIVY_APP_ID` still comes from whatever the
        // caller exported (see `apps/web/README.md`'s "Local PVP (dev)"
        // section for the exact command) — this config never hardcodes it.
        NEXT_PUBLIC_PVP_DEV: "true",
        NEXT_PUBLIC_MATCH_SERVER_URL: MATCH_SERVER_URL,
        // Server-only — read at runtime by `/api/lobby/identity`, so it
        // doesn't need to be present at BUILD time, only by the time
        // `next start` actually serves a request. Set here anyway (same
        // object) for one place that has to agree with the Worker's own
        // `IDENTITY_HMAC_SECRET` below.
        LOBBY_IDENTITY_SECRET: TEST_IDENTITY_HMAC_SECRET,
        // Finding 4: the dev-guest MINTING path (as opposed to the public
        // `NEXT_PUBLIC_PVP_DEV` above, which only controls the lobby UI's
        // visibility) is gated by this SEPARATE, server-only flag — see
        // `lib/identity/handleIdentityRequest.ts::isDevGuestModeEnabled`'s
        // doc comment (including why an additional `NODE_ENV` gate was
        // investigated and dropped as structurally unusable under any
        // `next start`-served deployment, this one included). Both guest
        // players in `e2e/online-match.spec.ts` have no real Privy login,
        // so this suite's production build needs the guest path reachable.
        PVP_DEV_GUESTS: "true",
      },
    },
    {
      // Stage 4b2: the @gom/match Worker, started via `wrangler dev
      // --local` (no Cloudflare account/login — same as `apps/match`'s own
      // `pnpm test`/`pnpm dev`). `pnpm --filter @gom/match exec` rather
      // than a `cwd` override runs this from the right package regardless
      // of where the pnpm workspace root ends up relative to this config
      // file. `--var` injects the two secrets this Worker needs directly
      // (no `.dev.vars` file to create/clean up) — `IDENTITY_HMAC_SECRET`
      // MUST match the Next.js server's `LOBBY_IDENTITY_SECRET` above.
      //
      // Phase 6 live verification (STATE.md): `SUPABASE_URL`/
      // `SUPABASE_SERVICE_ROLE_KEY` are NOT hardcoded here (never write a
      // real secret into a committed file) — `supabaseVars()` below only
      // forwards them as `--var` flags when the CALLER already exported
      // them (e.g. from Keychain: `SUPABASE_URL=$(security ...) pnpm
      // test:e2e`). Absent, as in every normal CI/local run, this suite
      // behaves exactly as before: the Worker's persistence flush is a
      // graceful no-op (see `src/persistence/supabaseWriter.ts`) — this
      // e2e suite has never needed a real Supabase project and still
      // doesn't for its own gates.
      command:
        `pnpm --filter @gom/match exec wrangler dev --port ${MATCH_SERVER_PORT} --local ` +
        `--var IDENTITY_HMAC_SECRET:${TEST_IDENTITY_HMAC_SECRET} ` +
        `--var TICKET_HMAC_SECRET:${TEST_TICKET_HMAC_SECRET} ` +
        `--var ALLOWED_ORIGINS:http://localhost:${WEB_PORT}` +
        supabaseVars(),
      // `port` and `url` are mutually exclusive in Playwright's webServer
      // config — `url` (below) is both the readiness check AND how
      // Playwright derives this entry's "is it already running" probe.
      // Every `/lobby*` route requires an `Origin` header once
      // `ALLOWED_ORIGINS` is configured (`checkOrigin` in `src/index.ts`) —
      // an unauthenticated readiness GET with neither `Origin` nor
      // `Authorization` still gets a real 403 (not a 404, which a
      // genuinely unknown route would return), and Playwright's own
      // `isURLAvailable` treats any status in `[200, 404)` as "server is
      // up" — a 403 counts, a 404 wouldn't, so this deliberately points at
      // a real `/lobby*` path rather than `/`.
      url: `${MATCH_SERVER_URL}/lobby`,
      reuseExistingServer: false,
      timeout: 60000,
      env: definedEnv(process.env),
    },
  ],
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
