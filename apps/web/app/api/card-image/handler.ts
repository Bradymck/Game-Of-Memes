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
 * server-side against the published manifest — never a client-supplied
 * URL. An id absent from `manifest.designs` (unknown, or a real but
 * still-`pending` design that hasn't been published yet) 404s; nothing
 * about this route can be used to fetch an arbitrary URL.
 */
import { NextRequest, NextResponse } from "next/server";
import { loadPublishedContent } from "@gom/content";

export interface CardImageRouteDeps {
  /** Fetches the manifest's recorded `sourceImageUrl` for a known id.
   * Production wires the real `fetch`; tests inject a fake so the
   * allowlist behavior is verified with zero network access. */
  imageFetch: (url: string) => Promise<Response>;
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

export async function handleCardImageRequest(
  req: NextRequest,
  deps: CardImageRouteDeps,
): Promise<NextResponse> {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "missing id" }, { status: 400 });
  }

  const { manifest } = loadPublishedContent();
  const entry = manifest.designs[id];
  if (!entry) {
    // Unknown id, OR a real id that simply isn't published yet — both
    // get the same 404. Distinguishing "pending" from "never existed"
    // here would let a caller enumerate which not-yet-published designs
    // exist, which this route has no business revealing.
    return new NextResponse(null, { status: 404 });
  }

  let upstream: Response;
  try {
    upstream = await deps.imageFetch(entry.sourceImageUrl);
  } catch (err) {
    console.error("/api/card-image: upstream fetch failed", err);
    return new NextResponse(null, { status: 502 });
  }
  if (!upstream.ok) {
    return new NextResponse(null, { status: 502 });
  }

  const contentType =
    upstream.headers.get("content-type") ?? DEFAULT_CONTENT_TYPE;
  const buffer = await upstream.arrayBuffer();
  return new NextResponse(buffer, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": CACHE_CONTROL,
    },
  });
}
