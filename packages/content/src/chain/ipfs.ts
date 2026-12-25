/**
 * `ipfs://` -> gateway HTTP mapping, used wherever this package needs an
 * `ipfs://`-prefixed tokenURI as a plain fetchable URL (`chain/
 * resolveOwnedInstances.ts`, `pipeline/ingest.ts`'s optional on-chain
 * verify step).
 *
 * REWRITTEN (finding #14): this used to hard-code a single gateway,
 * `nftstorage.link` — RETIRED (NFT.Storage's classic gateway shut down;
 * requests to it no longer resolve reliably). A single hard-coded gateway
 * is also a single point of failure even for one that IS still up: a
 * temporarily overloaded/rate-limited gateway shouldn't make every
 * `ipfs://` tokenURI in a build unresolvable. `IPFS_GATEWAYS` is an
 * ordered list of gateways with an actual maintenance track record
 * (Protocol Labs' own `ipfs.io` and `dweb.link`, plus Pinata's public
 * gateway) and `fetchIpfsJson` below tries them in order with a
 * per-attempt timeout, falling through to the next gateway on a timeout,
 * a network error, or a non-2xx response — never hanging a whole
 * ingest/verify run on one dead host.
 */
export const IPFS_GATEWAYS: readonly string[] = [
  "https://ipfs.io/ipfs/",
  "https://dweb.link/ipfs/",
  "https://gateway.pinata.cloud/ipfs/",
];

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * The single-URL form existing callers want when they don't need
 * multi-gateway fallback (e.g. `resolveOwnedInstances`'s injected
 * `MetadataFetch`, which already gets its own timeout/retry policy from
 * its caller) — maps to the FIRST (highest-priority) gateway in
 * `IPFS_GATEWAYS`. Non-`ipfs://` URIs (an already-`https://` Wield-hosted
 * tokenURI, the common case) pass through unchanged.
 */
export function ipfsToHttp(uri: string): string {
  if (uri.startsWith("ipfs://")) {
    return uri.replace("ipfs://", IPFS_GATEWAYS[0]!);
  }
  return uri;
}

/** Every candidate HTTP URL for one `ipfs://` URI, in gateway-priority
 * order — a non-`ipfs://` URI has exactly one candidate (itself). */
export function ipfsGatewayCandidates(uri: string): string[] {
  if (!uri.startsWith("ipfs://")) return [uri];
  const path = uri.slice("ipfs://".length);
  return IPFS_GATEWAYS.map((gateway) => `${gateway}${path}`);
}

/**
 * A minimal, LOCAL structural type for "a fetch-shaped function" —
 * deliberately NOT `typeof fetch`/`Response`/`AbortSignal` (the DOM lib's
 * global types). This package's `tsconfig.json` only includes `ES2022`
 * (no `DOM`), same as `packages/engine`/`packages/ai`'s "zero platform
 * lib" posture — and, concretely, `packages/ai` imports `@gom/content`
 * as TS SOURCE (a `workspace:*` dependency, not prebuilt `.d.ts`), so
 * `packages/ai`'s own `tsc --noEmit` re-typechecks this file under ITS
 * `lib` setting too. Referencing the ambient global `fetch`/`AbortSignal`
 * types here broke `pnpm --filter @gom/ai typecheck`, not just this
 * package's own — verified by trying exactly that during this rewrite.
 * A local structural type sidesteps needing `DOM` (or `@types/node`'s
 * newer global fetch typings) in ANY consuming package's `tsconfig.json`.
 */
export type FetchLike = (input: string) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

export interface FetchIpfsJsonOptions {
  /** Injected so tests run offline with fakes — never the real global
   * `fetch` called directly from a test. Defaults to the real
   * `globalThis.fetch` (present at runtime in Node 18+ and every
   * browser) for real callers (`pipeline/ingest.ts`, a future stage 2b
   * caller). */
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

function defaultFetch(): FetchLike {
  return (globalThis as unknown as { fetch: FetchLike }).fetch;
}

/**
 * `setTimeout`/`clearTimeout` are ALSO not declared by the `ES2022` lib
 * (they're DOM/Node-runtime globals, same category problem as
 * `FetchLike` avoiding `typeof fetch` — see that type's own doc comment
 * on why this package can't just add `DOM` to its `tsconfig.json`
 * without breaking `packages/ai`'s typecheck, which re-typechecks this
 * file as TS source). Grabbed off `globalThis` through a local
 * structural type instead of referencing the bare identifiers — both
 * Node and every browser provide real implementations at runtime.
 */
interface TimerGlobals {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}
const timers = globalThis as unknown as TimerGlobals;

/** Races `promise` against a timer — NOT a real network-level abort (this
 * package deliberately avoids depending on the ambient `AbortSignal`
 * type; see `FetchLike`'s own doc comment), so a timed-out real fetch
 * keeps running in the background with its eventual result simply
 * ignored. Acceptable for this package's use (a build-time ingest
 * utility, not a latency-sensitive hot path): the caller moves on to the
 * next gateway candidate exactly as if the slow one had failed. */
function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = timers.setTimeout(
      () => reject(new Error(`timed out after ${timeoutMs}ms: ${label}`)),
      timeoutMs,
    );
    promise.then(
      (value) => {
        timers.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        timers.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Fetches and JSON-parses one `ipfs://` (or plain `https://`) URI,
 * trying each `ipfsGatewayCandidates` entry in order with a
 * `timeoutMs`-bounded race per attempt. Throws only once every candidate
 * has failed, with every individual failure's message included — a
 * caller (`pipeline/ingest.ts`) decides whether to drop the design or
 * abort the whole run, this function never silently returns partial/
 * fabricated data.
 */
export async function fetchIpfsJson(
  uri: string,
  options: FetchIpfsJsonOptions = {},
): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? defaultFetch();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const candidates = ipfsGatewayCandidates(uri);

  const failures: string[] = [];
  for (const candidate of candidates) {
    try {
      const response = await withTimeout(
        fetchImpl(candidate),
        timeoutMs,
        candidate,
      );
      if (!response.ok) {
        failures.push(`${candidate}: HTTP ${response.status}`);
        continue;
      }
      return await response.json();
    } catch (error) {
      failures.push(`${candidate}: ${String(error)}`);
    }
  }

  throw new Error(
    `fetchIpfsJson: every gateway candidate failed for "${uri}" — ${failures.join("; ")}`,
  );
}
