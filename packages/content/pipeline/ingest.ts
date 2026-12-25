/**
 * `content:ingest` — Node script (real network I/O; excluded from this
 * package's `tsconfig.json` typecheck, same treatment `packages/engine/
 * scripts/make-golden.ts` and `packages/ai/sim/cli.ts` get). Pulls every
 * card DESIGN for each registered, classifiable collection from Wield's
 * bulk metadata endpoint and writes a raw snapshot per collection to
 * `raw/<slug>.json`.
 *
 * REWRITTEN (finding #1, BLOCKER — verified against the live API by an
 * independent reviewer): a prior version of this script believed no
 * Wield bulk-metadata listing endpoint existed and fell back to scanning
 * on-chain `tokenId` ranges via `getTokenRarity()`/`tokenURI()` multicall
 * — real network calls, but sampling only a handful of tokens per
 * collection (25 by construction) and inferring designs from whatever
 * happened to be opened on-chain at ingest time, which is why one
 * collection (`based-kids`) fell back to a hand-constructed fixture when
 * its scan window found zero opened tokens. That endpoint DOES exist:
 *
 *   GET https://build.wield.xyz/vibe/boosterbox/contractAddress/{contractAddress}/all-metadata
 *   header: API-KEY: <key>
 *
 * confirmed HTTP 200 for all 7 registered contracts, returning EVERY
 * design directly (`{success, metadata: [...], totalTokens}` — no
 * `tokenId` scanning, no chain calls, no sampling: `metadata.length`
 * already equals the collection's real design count, e.g. 111 for
 * `based-kids`, 1000 for `rotten-riches`). This script now calls that
 * endpoint exclusively; the on-chain sampler is deleted.
 *
 * Response shape per design row (`metadata[i]`), trimmed to what
 * `mapDesignRow` below keeps: `id` (a MongoDB ObjectId, returned as
 * `{buffer: {"0": n, ..., "11": n}}` — `objectIdBufferToHex` turns this
 * into a plain 24-hex-char string), `name`, `description`, `imageUrl`,
 * `odds.rarity` (one of the 5 tiers, already title-cased), `tokenRange`
 * (`{start, end, count}`), `traits: [{key, value}]` (creator custom
 * traits — empty array for a sparse design). Everything else the real
 * response carries (`originalImageUrl`, `wear`, `foil`, `isActive`,
 * `contractAddress`, `chainId`, `createdAt`, `updatedAt`, `disableFoil`,
 * `disableWear`, ...) is dropped — per the HARD RULE "strip anything
 * that is not card metadata; no owner addresses" (there is no owner
 * anywhere in this response to begin with; it's a design-level catalog,
 * not an ownership listing).
 *
 * Pagination: empirically, all 7 collections (including `rotten-riches`
 * at 1000 designs) return their FULL design list in one response with no
 * cursor/`hasMore`/`nextPage` field of any kind. `fetchAllDesigns` below
 * still defensively loops on a `cursor`-shaped field if one ever appears
 * in a future response, capped the same way `chain/
 * resolveOwnedInstances.ts`'s `fetchAllOwnedItems` caps Wield pagination
 * (finding #9), so a future paginated response can't hang this script
 * either.
 *
 * `WIELD_API_KEY` is read from the environment (populated by the shell
 * that invokes this script from Keychain, per the HARD RULE — this file
 * never mentions Keychain, never prints the key, never writes it to
 * disk) and sent as the `API-KEY` header. If it's missing, or every
 * attempt against the endpoint fails, `ingestFixture` below is the
 * documented fallback.
 *
 * PHASE 2C GROUND TRUTH: this endpoint only ever lists ACTIVE designs —
 * the creators REPUBLISHED their card sets, so a real, currently-minted
 * token can reference a design this endpoint no longer returns at all.
 * Verified live: `includeInactive=true` changes nothing (still confirmed
 * against the real API during this rewrite). This is why
 * `content:ingest` alone is no longer sufficient for a rich collection's
 * full coverage — `content:scan-tokens` (`pipeline/scanTokens.ts`)
 * observes designs directly from real minted tokens and records anything
 * this catalog is missing into `raw/observed/<slug>.json`; see
 * `src/pipeline/buildContent.ts`'s header comment for the union step
 * that combines the two. This script's own job (list every ACTIVE
 * design) is unchanged.
 *
 * Registry exclusions (`src/registry/exclusions.ts`) are filtered out
 * BEFORE this script ever writes `raw/<slug>.json` — an excluded design
 * must never appear in this repo's committed data at all, catalog
 * included.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { COLLECTION_REGISTRY, isClassifiable } from "../src/registry/index";
import { isExcludedDesign } from "../src/registry/exclusions";
import type { CollectionRegistryEntry } from "../src/registry/schema";
import { objectIdBufferToHex } from "../src/vendor/objectId";
import {
  RawSnapshotSchema,
  type RawSnapshot,
  type RawDesignSample,
  type RawTrait,
} from "../src/pipeline/rawSnapshot";
import { FIXTURE_SAMPLES } from "./fixtures/rawSamples";

const WIELD_BASE_URL = "https://build.wield.xyz/vibe/boosterbox";
const FETCH_TIMEOUT_MS = 20_000;
const MAX_RETRIES = 4;
const MAX_PAGES = 50;

interface WieldDesignRow {
  id?: import("../src/vendor/objectId").WieldObjectId | string;
  name?: unknown;
  description?: unknown;
  imageUrl?: unknown;
  tokenRange?: { start?: unknown; end?: unknown; count?: unknown };
  traits?: { key?: unknown; value?: unknown }[];
  odds?: { rarity?: unknown };
  /** Defensive: not observed on any of the 7 registered contracts today
   * (every response returns every design in one page), but checked in
   * case a future/different collection's response ever pages. */
  nextCursor?: unknown;
  cursor?: unknown;
}

interface WieldAllMetadataResponse {
  success?: unknown;
  metadata?: WieldDesignRow[];
  nextCursor?: unknown;
  cursor?: unknown;
}

function mapTraits(raw: WieldDesignRow["traits"]): RawTrait[] {
  if (!Array.isArray(raw)) return [];
  const traits: RawTrait[] = [];
  for (const entry of raw) {
    if (typeof entry?.key !== "string" || typeof entry?.value !== "string") {
      continue;
    }
    traits.push({ key: entry.key, value: entry.value });
  }
  return traits;
}

function mapDesignRow(row: WieldDesignRow): RawDesignSample | undefined {
  const id = objectIdBufferToHex(row.id);
  const rarity = row.odds?.rarity;
  if (
    id.length === 0 ||
    typeof row.name !== "string" ||
    row.name.length === 0 ||
    typeof rarity !== "string" ||
    rarity.length === 0
  ) {
    return undefined;
  }
  const tokenRange =
    row.tokenRange &&
    typeof row.tokenRange.start === "number" &&
    typeof row.tokenRange.end === "number" &&
    typeof row.tokenRange.count === "number"
      ? {
          start: row.tokenRange.start,
          end: row.tokenRange.end,
          count: row.tokenRange.count,
        }
      : undefined;

  return {
    id,
    name: row.name,
    ...(typeof row.description === "string"
      ? { description: row.description }
      : {}),
    ...(typeof row.imageUrl === "string" ? { imageUrl: row.imageUrl } : {}),
    rarity,
    ...(tokenRange ? { tokenRange } : {}),
    traits: mapTraits(row.traits),
  };
}

function extractCursor(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

async function fetchWithBackoff(
  url: string,
  headers: Record<string, string>,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (response.status === 429) {
        const retryAfterHeader = response.headers.get("retry-after");
        const retryAfterMs = retryAfterHeader
          ? Number(retryAfterHeader) * 1000
          : NaN;
        const backoffMs = Number.isFinite(retryAfterMs)
          ? retryAfterMs
          : 1000 * 2 ** attempt;
        console.warn(
          `  429 rate-limited, backing off ${backoffMs}ms (attempt ${attempt}/${MAX_RETRIES})`,
        );
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      const backoffMs = 500 * attempt;
      console.warn(
        `  retry ${attempt}/${MAX_RETRIES} after ${backoffMs}ms (${String(error).slice(0, 160)})`,
      );
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw (
    lastError ?? new Error(`fetchWithBackoff: exhausted retries for ${url}`)
  );
}

/**
 * Fetches every design for one contract from Wield's all-metadata
 * endpoint. Loops on a cursor if the response ever carries one (see the
 * file header comment — not observed live on any of the 7 registered
 * contracts, defensive only), capped at `MAX_PAGES` per the same
 * bounded-pagination posture finding #9 applies to `chain/
 * resolveOwnedInstances.ts`.
 */
async function fetchAllDesigns(
  contractAddress: string,
  apiKey: string | undefined,
): Promise<WieldDesignRow[]> {
  const headers: Record<string, string> = apiKey ? { "API-KEY": apiKey } : {};
  const rows: WieldDesignRow[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(
      `${WIELD_BASE_URL}/contractAddress/${contractAddress}/all-metadata`,
    );
    if (cursor) url.searchParams.set("cursor", cursor);

    const response = await fetchWithBackoff(url.toString(), headers);
    if (!response.ok) {
      throw new Error(
        `all-metadata request failed: HTTP ${response.status} ${response.statusText}`,
      );
    }
    const body = (await response.json()) as WieldAllMetadataResponse;
    if (Array.isArray(body.metadata)) rows.push(...body.metadata);

    const nextCursor = extractCursor(body.nextCursor ?? body.cursor);
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
    console.log(`  paginating (page ${page + 2})...`);
  }

  return rows;
}

async function ingestLive(
  entry: CollectionRegistryEntry,
  apiKey: string | undefined,
): Promise<RawSnapshot | undefined> {
  const rows = await fetchAllDesigns(entry.contractAddress, apiKey);
  const samples = rows
    .map(mapDesignRow)
    .filter((s): s is RawDesignSample => s !== undefined)
    .filter((s) => !isExcludedDesign(entry.collectionSlug, s.id, s.traits));
  if (samples.length === 0) return undefined;
  return {
    collectionSlug: entry.collectionSlug,
    contractAddress: entry.contractAddress,
    chainId: 8453,
    source: "live",
    samples,
  };
}

function ingestFixture(
  entry: CollectionRegistryEntry,
): RawSnapshot | undefined {
  const samples = FIXTURE_SAMPLES[entry.collectionSlug];
  if (!samples) return undefined;
  return {
    collectionSlug: entry.collectionSlug,
    contractAddress: entry.contractAddress,
    chainId: 8453,
    source: "fixture",
    samples,
  };
}

async function main(): Promise<void> {
  const apiKey = process.env.WIELD_API_KEY;
  console.log(
    `WIELD_API_KEY: ${apiKey ? "found" : "MISSING — live requests will likely 401/403; falling back to fixtures per collection"}`,
  );

  const rawDir = join(dirname(fileURLToPath(import.meta.url)), "..", "raw");
  mkdirSync(rawDir, { recursive: true });

  const summary: { slug: string; source: string; count: number }[] = [];

  for (const entry of COLLECTION_REGISTRY) {
    if (!isClassifiable(entry.policy)) {
      console.log(
        `${entry.collectionSlug}: skipped (registry policy is "blocked")`,
      );
      continue;
    }

    console.log(
      `${entry.collectionSlug}: fetching all-metadata (contract ${entry.contractAddress})...`,
    );
    let snapshot: RawSnapshot | undefined;
    try {
      snapshot = await ingestLive(entry, apiKey);
    } catch (error) {
      console.warn(
        `${entry.collectionSlug}: live ingest failed entirely (${String(error).slice(0, 200)})`,
      );
    }

    if (!snapshot) {
      const existingPath = join(rawDir, `${entry.collectionSlug}.json`);
      if (existsSync(existingPath)) {
        console.log(
          `${entry.collectionSlug}: live fetch found nothing new — keeping existing raw/${entry.collectionSlug}.json unchanged`,
        );
        const existing = RawSnapshotSchema.parse(
          JSON.parse(readFileSync(existingPath, "utf8")),
        );
        summary.push({
          slug: entry.collectionSlug,
          source: `${existing.source} (unchanged)`,
          count: existing.samples.length,
        });
        continue;
      }
      snapshot = ingestFixture(entry);
      if (!snapshot) {
        console.warn(
          `${entry.collectionSlug}: no live data and no fixture available — skipping`,
        );
        continue;
      }
      console.log(
        `${entry.collectionSlug}: falling back to committed fixture samples`,
      );
    }

    const validated = RawSnapshotSchema.parse(snapshot);
    writeFileSync(
      join(rawDir, `${entry.collectionSlug}.json`),
      JSON.stringify(validated, null, 2) + "\n",
    );
    summary.push({
      slug: entry.collectionSlug,
      source: validated.source,
      count: validated.samples.length,
    });
    console.log(
      `${entry.collectionSlug}: wrote ${validated.samples.length} design(s) (source=${validated.source})`,
    );
  }

  console.log("\ningest summary:");
  for (const row of summary) {
    console.log(`  ${row.slug}: ${row.count} design(s), source=${row.source}`);
  }
}

main().catch((error) => {
  console.error("ingest failed:", error);
  process.exitCode = 1;
});
