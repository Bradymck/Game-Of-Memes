/**
 * Shared decoder for Wield/VibeMarket's MongoDB ObjectId wire shape —
 * `{buffer: {"0": n, ..., "11": n}}` — into a plain 24-hex-char string.
 *
 * Phase 2c ground truth: the creators REPUBLISHED their card sets (live
 * tokens now reference retired design documents), so the bulk `all-
 * metadata` design catalog permanently misses roughly half of a rich
 * collection's real live tokens (a catalog REPLACEMENT, not a lag that
 * self-heals — see `instances/resolveInstance.ts`'s header comment for
 * the full story). The vendor's own per-token endpoints
 * (`GET /vibe/boosterbox/?contractAddress=...&tokenId=...` and the owner
 * listing `GET /vibe/boosterbox/owner/{owner}`, both with
 * `includeMetadata=true`) expose the RESOLVED design a token actually
 * carries via `computedMetadataId` — a MongoDB ObjectId, same wire shape
 * as the catalog's own `metadata[].id` (confirmed identical type for
 * ACTIVE designs), stable per design and unaffected by a later
 * republish. This decoder is the one place every caller (the ingest
 * pipeline, `chain/resolveOwnedInstances.ts`, `apps/match`'s
 * `resolvePending.ts`) turns that wire shape into the plain hex string
 * this package's design ids are keyed on.
 *
 * Pure, platform-neutral (no `Buffer`, no `node:` import) — this
 * package's `tsconfig.base.json` has no `node`/`dom` lib, and the
 * Cloudflare Workers runtime (`apps/match`) needs this exact function
 * too.
 */

export interface WieldObjectId {
  buffer?: Record<string, number>;
}

/** Falls back to `String(id)` for anything that isn't the documented
 * `{buffer: {...}}` shape (a future API change returning a plain string
 * id) so a caller degrades gracefully instead of throwing over one
 * malformed/legacy id. Returns `""` only when neither shape is usable —
 * every real caller treats an empty id as "skip this row", never as a
 * valid (if unusual) identity. */
export function objectIdBufferToHex(
  id: WieldObjectId | string | undefined | null,
): string {
  if (typeof id === "string" && id.length > 0) return id;
  const buffer = id && typeof id === "object" ? id.buffer : undefined;
  if (!buffer) return "";
  const bytes: string[] = [];
  for (let i = 0; i < 12; i++) {
    const byte = buffer[String(i)];
    if (typeof byte !== "number") return "";
    bytes.push(byte.toString(16).padStart(2, "0"));
  }
  return bytes.join("");
}

/**
 * NOTE ON A REJECTED SHORTER FORM: an earlier version of this file also
 * exported a `computedMetadataIdHex8` helper (the first 8 hex chars only)
 * for `classifier/designKey.ts`'s rich-design id suffix, matching the
 * plan's literal "first 8 hex" text. Verified FALSE against real,
 * at-scale data (`content:scan-tokens` observing hundreds of `mythic-
 * y2kgames`/`vibe-most-wanted` designs): a MongoDB ObjectId's first 4
 * bytes encode a Unix-SECOND timestamp, and a collection's designs are
 * typically bulk-created in batches, so genuinely different designs
 * (several sharing the same picked name too, e.g. many "Final Fantasy"
 * character designs) land in the identical second — real, observed
 * 8-char collisions between different designs, not a theoretical edge
 * case, and a "detect and lengthen just the colliding ones at build
 * time" fix was tried and rejected too: a client (`resolveInstance`, by
 * design a pure function with no lookup table) has no way to know which
 * ids some remote build process decided needed a longer suffix, and
 * would keep computing the short default forever. `designKey.ts` now
 * embeds the FULL `computedMetadataId` unconditionally — see that file's
 * own "EVIDENCE-BASED DEVIATION" doc comment for the complete story.
 */
