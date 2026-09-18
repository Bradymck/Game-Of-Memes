/**
 * Card image URL canonicalization — finding NEW-1's join index matches a
 * live token's tokenURI `image`/`imageUrl` against a design's own
 * `imageUrl` (from Wield's all-metadata endpoint) by exact string
 * equality, so both sides need to land on the SAME canonical form.
 *
 * Verified live: every real VibeMarket/Wield image URL observed (both a
 * design's catalog `imageUrl` and a live token's tokenURI `image`) is
 * served through a same-origin proxy that encodes the actual asset URL as
 * a `url` query parameter —
 * `https://vibechain.com/api/proxy?url=https%3A%2F%2Fimagedelivery.net%2F...`
 * — and for a given design, the design catalog row and every live token
 * minted from it carry the BYTE-IDENTICAL wrapped string. Canonicalizing
 * here is therefore a no-op on today's real data; it exists so a
 * different wrapper, a cache-busting query param, or a future proxy
 * generation doesn't silently break the join the moment it's introduced.
 *
 * Deliberately implemented with plain regex/string parsing rather than
 * the WHATWG `URL`/`URLSearchParams` globals: this package's `src/` has
 * no DOM or Node type dependency (`tsconfig.base.json`'s `lib` is
 * `["ES2022"]` only, no `"dom"`), matching the rest of `packages/content`
 * (no I/O, platform-neutral) and `packages/engine`'s own "zero platform
 * dependency" rule — only the excluded-from-typecheck `pipeline/*.ts` CLI
 * scripts use real fetch/URL globals.
 */

const URL_PATTERN =
  /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#.*)?$/;

interface ParsedUrl {
  scheme: string;
  host: string;
  path: string;
  query?: string;
}

function parseUrl(input: string): ParsedUrl | undefined {
  const match = URL_PATTERN.exec(input);
  if (!match) return undefined;
  const [, scheme, host, path, query] = match;
  return {
    scheme: scheme!.toLowerCase(),
    host: host!,
    path: path ?? "",
    query,
  };
}

function decodeComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Manual `application/x-www-form-urlencoded` query lookup (no
 * `URLSearchParams` global — see file header) — first matching `key`,
 * decoded; `undefined` when absent. */
function getQueryParam(
  query: string | undefined,
  key: string,
): string | undefined {
  if (!query) return undefined;
  for (const pair of query.split("&")) {
    if (pair.length === 0) continue;
    const eq = pair.indexOf("=");
    const rawKey = eq === -1 ? pair : pair.slice(0, eq);
    if (decodeComponentSafe(rawKey) !== key) continue;
    const rawValue = eq === -1 ? "" : pair.slice(eq + 1);
    return decodeComponentSafe(rawValue);
  }
  return undefined;
}

/**
 * Finding #4(b) (MAJOR, verified live): Cloudflare Images (the CDN behind
 * every real `imagedelivery.net` URL this package has ever seen) serves
 * the SAME underlying image at MULTIPLE path variants —
 * `/<account-hash>/<image-id>/public`, `/<account-hash>/<image-id>/w=609,
 * h=864,fit=cover`, etc. — and a live wallet's tokenURI `image` does not
 * reliably carry the SAME variant a design's own catalog `imageUrl` was
 * recorded with. Verified directly against a live `vibe-most-wanted`
 * token minted from a real, already-cataloged Common design: the
 * catalog's own `imageUrl` used the `w=609,h=864,fit=cover` variant,
 * while a freshly-fetched live token with the IDENTICAL image id used
 * `/public` — a byte-for-byte join on the full path (this function's
 * pre-fix behavior) missed a design the join index genuinely already
 * had, for no reason but a resizing parameter neither side controls
 * per-request. The image ID is the stable identity; the variant is not.
 */
const IMAGE_DELIVERY_HOST = "imagedelivery.net";

/** For an `imagedelivery.net` path only (`/<account-hash>/<image-id>/
 * <variant>`, verified live to always be exactly 3 non-empty segments),
 * drops the trailing variant segment, keeping `/<account-hash>/<image-
 * id>` as the stable identity. Any other shape (a malformed path, an
 * account/image-id-only URL with no variant at all) is returned
 * unchanged — this is an additive canonicalization for one specific,
 * verified vendor pattern, never a generic "drop the last path segment"
 * rule that could accidentally collapse two DIFFERENT images sharing a
 * host but not this exact shape. */
function dropImageDeliveryVariant(host: string, path: string): string {
  if (host !== IMAGE_DELIVERY_HOST) return path;
  const segments = path.split("/").filter((s) => s.length > 0);
  if (segments.length !== 3) return path;
  return `/${segments[0]}/${segments[1]}`;
}

/**
 * Unwraps a `url=`-query-param proxy (recursively, in case of nested
 * proxies), strips any other query string/fragment, and canonicalizes
 * known CDN variant paths (finding #4(b), above) — keeping only
 * `scheme://host` + a stable path as the join identity. Never throws — an
 * unparseable string (attacker-controlled tokenURI `image` field) is
 * returned trimmed, unchanged, so a malformed value still gets a
 * consistent (if merely non-matching) canonical form rather than crashing
 * a whole batch resolution over one bad token.
 */
export function canonicalizeImageUrl(raw: string): string {
  const trimmed = raw.trim();
  const parsed = parseUrl(trimmed);
  if (!parsed) return trimmed;
  const inner = getQueryParam(parsed.query, "url");
  if (inner && inner.length > 0) {
    return canonicalizeImageUrl(inner);
  }
  const host = parsed.host.toLowerCase();
  const path = dropImageDeliveryVariant(host, parsed.path);
  return `${parsed.scheme}://${parsed.host}${path}`;
}

/** The hostname of an already-canonicalized image URL, lowercased, port
 * stripped — `undefined` for a value that never parsed as a
 * `scheme://host/...` URL at all (e.g. a bare relative path like
 * `PLACEHOLDER_CARD_IMAGE`). Used by `resolveInstance` to verify a live
 * token's image at least comes from the same vendor host as this
 * collection's own known designs before trusting the sparse generic-id
 * fallback (finding NEW-1's "still verify the image belongs to that
 * collection"). */
export function imageUrlHostname(canonicalUrl: string): string | undefined {
  const parsed = parseUrl(canonicalUrl);
  if (!parsed || parsed.host.length === 0) return undefined;
  const host = (parsed.host.split(":")[0] ?? parsed.host).toLowerCase();
  return host.length > 0 ? host : undefined;
}
