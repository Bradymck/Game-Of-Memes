/**
 * Stage 4b1: where the `@gom/match` Worker lives, and the one flag that
 * gates every PVP-online code path behind (per the plan's Milestone B:
 * "two humans finish a match ... behind a dev flag"). Every other stage
 * 4b1 module (`lobbyApi.ts`, `gameClient.ts`, `useOnlineMatch.ts`) reads
 * the Worker's address through this file rather than `process.env`
 * directly, so there is exactly one place that knows the env var names.
 *
 * `NEXT_PUBLIC_*` (both vars here): per `credentials.md`'s rule, that
 * prefix is for values safe to ship to the browser. Neither the Worker's
 * base URL nor "is PVP dev mode on" is a secret — the identity/ticket
 * HMAC secrets that actually gate access (`LOBBY_IDENTITY_SECRET`, the
 * Worker's own `IDENTITY_HMAC_SECRET`/`TICKET_HMAC_SECRET`) are server-
 * only and never referenced from this file.
 */

/** Strips exactly one trailing slash (if present) so callers can join a
 * path with a single `/` without ever producing `//`. */
function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/**
 * The Worker's HTTP base URL, e.g. `http://localhost:8787` for local dev
 * next to `pnpm --filter @gom/match dev` (see `apps/match/README.md`'s
 * "Running next to apps/web"), or a real `*.workers.dev`/custom domain
 * once deployed. Throws rather than silently falling back to a guessed
 * default — a misconfigured deployment should fail loudly at the first
 * call site, not connect to the wrong (or no) server.
 */
export function getMatchServerHttpUrl(): string {
  const raw = process.env.NEXT_PUBLIC_MATCH_SERVER_URL;
  if (!raw || raw.trim().length === 0) {
    throw new Error(
      "NEXT_PUBLIC_MATCH_SERVER_URL is required (e.g. http://localhost:8787 for local dev — see apps/match/README.md)",
    );
  }
  return stripTrailingSlash(raw.trim());
}

/**
 * The same Worker, as a WebSocket URL (`http`->`ws`, `https`->`wss`) —
 * derived from `getMatchServerHttpUrl()` rather than a second env var, so
 * the two can never drift apart pointing at different hosts.
 */
export function getMatchServerWsUrl(): string {
  const http = getMatchServerHttpUrl();
  if (http.startsWith("https://"))
    return `wss://${http.slice("https://".length)}`;
  if (http.startsWith("http://")) return `ws://${http.slice("http://".length)}`;
  throw new Error(
    `NEXT_PUBLIC_MATCH_SERVER_URL must start with http:// or https:// (got "${http}")`,
  );
}

/**
 * The Milestone B dev flag: PVP-online UI/routes are only ever reachable
 * when this is explicitly `"true"` (not merely truthy/non-empty — a typo'd
 * value like `"1"` or `"yes"` fails closed, matching `apps/match/README.
 * md`'s own "never enabled by default" language for the dev guest flow
 * this same variable also gates in `app/api/lobby/identity/route.ts`).
 */
export function isPvpDevEnabled(): boolean {
  return process.env.NEXT_PUBLIC_PVP_DEV === "true";
}
