/**
 * The testable core of `GET /api/card-image?id=<definitionId>` — same
 * `route.ts`/`handler.ts` split as `/api/collection` and `/api/lobby/
 * identity`, for the same reason: an injectable `imageFetch` so tests
 * never make a real network call.
 *
 * Per the plan's "Art" rule: the game renders only images pinned into a
 * published content snapshot, proxied through this same-origin route so
 * no third-party image host is ever embedded directly in a page an
 * opponent's browser loads. The allowlist is BY DEFINITION ID, resolved
 * server-side — never a client-supplied URL.
 *
 * Phase 2c: a PENDING id (absent from `manifest.designs`) is no longer
 * an automatic 404 — pending cards are now playable online (verified
 * server-side by `apps/match`'s `resolvePending.ts`), so their art needs
 * to render too, including the OPPONENT's pending card, whose owning
 * wallet this browser never called `/api/collection` for. This route
 * resolves a pending id's real vendor image URL from `/api/collection`'s
 * own cache (`getCachedPendingDefinition` — the SAME cache that route
 * already populated; no second network/chain call, no client-supplied
 * URL, no owner parameter needed at all — see that function's own doc
 * comment for why a pending id is globally, not per-owner, unique). An
 * id that's neither published nor found in the cache still 404s, exactly
 * as before.
 *
 * Finding #7 (MINOR, verified live): the ALLOWLIST already stops this
 * route from fetching an arbitrary URL, but it did nothing to bound a
 * slow, huge, or wrongly-typed response from the one host it DOES trust
 * (the third-party vendor's own image host) — no fetch timeout (a
 * hanging upstream held the request open indefinitely), no response size
 * cap (an upstream returning gigabytes would be buffered into memory in
 * full via `arrayBuffer()` before this route could reject it), no
 * content-type check (a compromised/misconfigured upstream returning
 * `text/html` or an octet stream would still be served to the client
 * with whatever content-type it claims), and no rate limit (every OTHER
 * route this app exposes — `/api/collection`, `/api/lobby/identity` —
 * already has one; this was the one gap). All four added below, same
 * postures already established elsewhere in this app.
 */
import { NextRequest, NextResponse } from "next/server";
import { loadPublishedContent } from "@gom/content";
import { clientIp } from "../../../lib/identity/handleIdentityRequest";
import { checkRateLimit } from "../../../lib/identity/rateLimit";
import { getCachedPendingDefinition } from "../collection/handler";

export interface CardImageRouteDeps {
  /** Fetches the manifest's recorded `sourceImageUrl` for a known id,
   * given an `AbortSignal` this handler owns (finding #7's timeout).
   * Production wires the real `fetch`; tests inject a fake so the
   * allowlist behavior is verified with zero network access — a fake
   * that ignores the signal entirely is still a valid, non-hanging test
   * double. */
  imageFetch: (url: string, signal: AbortSignal) => Promise<Response>;
  /** Injectable clock — tests pass a fixed value for deterministic rate-
   * limit assertions instead of racing `Date.now()`. */
  now?: () => number;
}

const DEFAULT_CONTENT_TYPE = "image/png";
/**
 * One hour, not "immutable": a design's `sourceImageUrl` is recorded per
 * published content version and is stable WITHIN one version, but a
 * `content:build` re-ingest (documented in `manifest.ts` as a real risk —
 * "mutable tokenURIs") can change which URL a given id maps to across
 * versions/redeploys. Short enough to still meaningfully reduce upstream
 * fetches; long enough that a card's art doesn't refetch on every render.
 */
const CACHE_CONTROL = "public, max-age=3600";

/** Finding #7: same `AbortController` timeout pattern `lib/server/
 * wieldClient.ts` already uses for the Wield/tokenURI fetches — a hanging
 * third-party image host can no longer hold this route's request open
 * indefinitely. */
const FETCH_TIMEOUT_MS = 10_000;

/** Finding #7: a same-origin image proxy has no business ever buffering
 * more than a normal card image's worth of bytes into memory — 5 MB is
 * generous headroom above any real card art this app serves today. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Finding #7: only ever serve a response whose own declared content-type
 * is an image — a compromised/misconfigured upstream returning HTML (an
 * error page, a login wall) or an octet-stream must not be proxied
 * through to a client as if it were card art. */
function isAllowedImageContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  return contentType.toLowerCase().split(";")[0]!.trim().startsWith("image/");
}

/**
 * Reads `response`'s body up to `maxBytes`, returning `null` (never
 * throwing) if it's too large — checked against a declared
 * `Content-Length` first (cheap, no read at all), then enforced for real
 * while streaming in case that header is missing or understates the
 * truth. Streaming (rather than one `arrayBuffer()` call, which buffers
 * the ENTIRE body before this function could ever reject it) is what
 * makes the cap actually bound memory use against an upstream that lies
 * about its own length.
 */
async function readBoundedArrayBuffer(
  response: Response,
  maxBytes: number,
): Promise<ArrayBuffer | null> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return null;
  }

  if (!response.body) {
    // No readable stream (e.g. a body-less Response some test doubles
    // construct) — fall back to one bounded read.
    const buffer = await response.arrayBuffer();
    return buffer.byteLength > maxBytes ? null : buffer;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined.buffer;
}

export async function handleCardImageRequest(
  req: NextRequest,
  deps: CardImageRouteDeps,
): Promise<NextResponse> {
  const now = deps.now ?? (() => Date.now());

  if (!checkRateLimit(`card-image:${clientIp(req)}`, now())) {
    return NextResponse.json({ error: "rate limited" }, { status: 429 });
  }

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "missing id" }, { status: 400 });
  }

  const { manifest } = loadPublishedContent();
  const publishedEntry = manifest.designs[id];

  let sourceImageUrl: string | undefined = publishedEntry?.sourceImageUrl;
  if (!sourceImageUrl) {
    // Phase 2c: not published — try resolving a PENDING id's real vendor
    // image from `/api/collection`'s own cache (never a client-supplied
    // URL — see `getCachedPendingDefinition`'s own doc comment for why
    // no owner parameter is needed).
    sourceImageUrl = getCachedPendingDefinition(id)?.metadata.image;
  }
  if (!sourceImageUrl) {
    // Unknown id, a real id that simply isn't published AND isn't in the
    // cache yet either. Distinguishing these here would let a caller
    // enumerate which not-yet-published designs exist, which this route
    // has no business revealing — one 404 for all of them.
    return new NextResponse(null, { status: 404 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let upstream: Response;
  try {
    upstream = await deps.imageFetch(sourceImageUrl, controller.signal);
  } catch (err) {
    console.error("/api/card-image: upstream fetch failed", err);
    return new NextResponse(null, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
  if (!upstream.ok) {
    return new NextResponse(null, { status: 502 });
  }

  const contentType = upstream.headers.get("content-type");
  if (!isAllowedImageContentType(contentType)) {
    console.error(
      `/api/card-image: rejected non-image content-type "${contentType}" from upstream for id "${id}"`,
    );
    return new NextResponse(null, { status: 502 });
  }

  const buffer = await readBoundedArrayBuffer(upstream, MAX_IMAGE_BYTES);
  if (buffer === null) {
    console.error(
      `/api/card-image: upstream response for id "${id}" exceeded the ${MAX_IMAGE_BYTES}-byte cap`,
    );
    return new NextResponse(null, { status: 502 });
  }

  return new NextResponse(buffer, {
    status: 200,
    headers: {
      "Content-Type": contentType ?? DEFAULT_CONTENT_TYPE,
      "Cache-Control": CACHE_CONTROL,
    },
  });
}
