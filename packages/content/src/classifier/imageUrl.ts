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
 * Unwraps a `url=`-query-param proxy (recursively, in case of nested
 * proxies) and strips any other query string/fragment, keeping only
 * `scheme://host` + path as the stable identity. Never throws — an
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
  return `${parsed.scheme}://${parsed.host}${parsed.path}`;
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
