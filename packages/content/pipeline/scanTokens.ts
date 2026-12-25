/**
 * `content:scan-tokens` — Node script (real network I/O; excluded from
 * this package's tsconfig, same treatment `ingest.ts`/`build.ts` get).
 * Phase 2c's fix for the catalog-republish gap (see
 * `src/pipeline/buildContent.ts`'s and `src/instances/resolveInstance.ts`'s
 * header comments for the full ground truth): the bulk `all-metadata`
 * catalog only ever lists ACTIVE designs, and a real, currently-minted
 * token can reference a design that catalog no longer returns AT ALL —
 * `includeInactive=true` changes nothing (verified live). There is no
 * bulk "give me every design, active or not" endpoint. The only way to
 * discover a retired-but-still-held design is to look at real, live
 * tokens directly.
 *
 * For each RICH classifiable collection (`richTraitKeys.length > 0` —
 * sparse collections classify fully from on-chain rarity alone and have
 * nothing to gain from this scan): iterates tokenIds spread across the
 * collection's real id range (the same exponential-probe approach
 * `sampleTokens.ts`/`probeLive.ts` use to find an approximate upper
 * bound), calling the vendor's per-token RESOLVED-design endpoint —
 *
 *   GET https://build.wield.xyz/vibe/boosterbox/?contractAddress=<addr>
 *       &tokenId=<id>&chainId=8453&includeMetadata=true
 *   header: API-KEY: <key>
 *
 * — batched with bounded concurrency and 429 backoff, skipping any token
 * whose on-chain `rarity` is 0 (unopened/not yet assigned) or whose
 * response lacks `computedMetadataId`/`metadata` entirely. Every DISTINCT
 * `computedMetadataId` observed this way (deduped — many tokens share one
 * design) is recorded into `raw/observed/<slug>.json`, in the SAME
 * `RawDesignSample` shape `ingest.ts` writes for a catalog row, so
 * `pipeline/buildContent.ts`'s union step treats the two sources
 * identically. Registry exclusions (`src/registry/exclusions.ts`) are
 * filtered out before writing, same as `ingest.ts`.
 *
 * `GOM_SCAN_TOKENS_CAP` (env, default 600) bounds how many tokenIds this
 * script will ever probe per collection — real network cost scales
 * linearly with this, so a caller re-running this frequently (the
 * documented re-scan cadence in `STATE.md`) can dial it down.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { COLLECTION_REGISTRY, isClassifiable } from "../src/registry/index";
import { isExcludedDesign } from "../src/registry/exclusions";
import type { CollectionRegistryEntry } from "../src/registry/schema";
import { objectIdBufferToHex } from "../src/vendor/objectId";
import { rarityFromOnChainValue } from "../src/baseStats";
import {
  RawSnapshotSchema,
  type RawSnapshot,
  type RawDesignSample,
} from "../src/pipeline/rawSnapshot";

const BOOSTERBOX_URL = "https://build.wield.xyz/vibe/boosterbox/";
const FETCH_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 3;
const MAX_UPPER_BOUND = 200_000;
const CONCURRENCY = 5;

const DEFAULT_CAP = 600;

function scanCap(): number {
  const raw = process.env.GOM_SCAN_TOKENS_CAP;
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CAP;
}

interface WieldObjectId {
  buffer?: Record<string, number>;
}

interface WieldTrait {
  key?: unknown;
  value?: unknown;
}

interface WieldBoosterBoxMetadata {
  name?: unknown;
  description?: unknown;
  imageUrl?: unknown;
  traits?: WieldTrait[];
}

interface WieldBoosterBoxResponse {
  success?: unknown;
  boosterBox?: {
    rarity?: unknown;
    status?: unknown;
    computedMetadataId?: WieldObjectId | string;
    metadata?: WieldBoosterBoxMetadata;
  };
}

async function fetchBoosterBox(
  contractAddress: string,
  tokenId: number,
  apiKey: string,
): Promise<WieldBoosterBoxResponse["boosterBox"] | undefined> {
  const url = new URL(BOOSTERBOX_URL);
  url.searchParams.set("contractAddress", contractAddress);
  url.searchParams.set("tokenId", String(tokenId));
  url.searchParams.set("chainId", "8453");
  url.searchParams.set("includeMetadata", "true");

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await fetch(url.toString(), {
        headers: { "API-KEY": apiKey },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (response.status === 429) {
        const backoffMs = 500 * 2 ** attempt;
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        continue;
      }
      if (!response.ok) return undefined;
      const body = (await response.json()) as WieldBoosterBoxResponse;
      return body.boosterBox;
    } catch {
      const backoffMs = 300 * attempt;
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  return undefined;
}

/** Same exponential-probe approach as `sampleTokens.ts`/`probeLive.ts` —
 * doesn't need to be exact, only roughly right so scanned ids spread
 * across the real token id space instead of mostly 404ing. Uses the
 * boosterbox endpoint itself (a token that 404s/never-existed has no
 * `boosterBox` at all) rather than the public per-token metadata
 * endpoint, since that's the one this script already calls. */
async function findApproxUpperBound(
  contractAddress: string,
  apiKey: string,
): Promise<number> {
  let lastGood = 1;
  let probe = 1;
  while (probe <= MAX_UPPER_BOUND) {
    const box = await fetchBoosterBox(contractAddress, probe, apiKey);
    if (!box) break;
    lastGood = probe;
    probe *= 4;
  }
  return lastGood;
}

function spreadTokenIds(upperBound: number, count: number): number[] {
  const ids: number[] = [];
  for (let i = 1; i <= count; i++) {
    ids.push(Math.max(1, Math.round((i * upperBound) / (count + 1))));
  }
  return [...new Set(ids)];
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function runner(): Promise<void> {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!);
    }
  }
  const poolSize = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: poolSize }, runner));
  return results;
}

function mapTraits(raw: WieldTrait[] | undefined): RawDesignSample["traits"] {
  if (!Array.isArray(raw)) return [];
  const traits: RawDesignSample["traits"] = [];
  for (const entry of raw) {
    if (typeof entry.key !== "string" || typeof entry.value !== "string") {
      continue;
    }
    traits.push({ key: entry.key, value: entry.value });
  }
  return traits;
}

async function scanCollection(
  entry: CollectionRegistryEntry,
  apiKey: string,
  cap: number,
): Promise<RawDesignSample[]> {
  const upperBound = await findApproxUpperBound(entry.contractAddress, apiKey);
  console.log(`  ${entry.collectionSlug}: approx upper bound ${upperBound}`);
  const candidates = spreadTokenIds(upperBound, cap);

  const boxes = await mapWithConcurrency(candidates, CONCURRENCY, (tokenId) =>
    fetchBoosterBox(entry.contractAddress, tokenId, apiKey),
  );

  const byId = new Map<string, RawDesignSample>();
  for (const box of boxes) {
    if (!box) continue;
    const rarityOnChain = typeof box.rarity === "number" ? box.rarity : 0;
    if (rarityOnChain <= 0) continue; // unopened/not yet assigned
    if (!box.computedMetadataId || !box.metadata) continue;

    const id = objectIdBufferToHex(box.computedMetadataId);
    if (id.length === 0) continue;
    const traits = mapTraits(box.metadata.traits);
    if (isExcludedDesign(entry.collectionSlug, id, traits)) continue;
    if (byId.has(id)) continue; // already observed this design

    let rarity: string;
    try {
      rarity = rarityFromOnChainValue(rarityOnChain);
    } catch {
      continue;
    }

    const name =
      typeof box.metadata.name === "string" ? box.metadata.name : undefined;
    if (!name) continue;

    byId.set(id, {
      id,
      name,
      ...(typeof box.metadata.description === "string"
        ? { description: box.metadata.description }
        : {}),
      ...(typeof box.metadata.imageUrl === "string"
        ? { imageUrl: box.metadata.imageUrl }
        : {}),
      rarity,
      traits,
    });
  }

  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

async function main(): Promise<void> {
  const apiKey = process.env.WIELD_API_KEY;
  if (!apiKey) {
    console.error(
      "content:scan-tokens: WIELD_API_KEY is required (this endpoint needs the API key, unlike the public per-token metadata endpoint) — nothing to do.",
    );
    process.exitCode = 1;
    return;
  }

  const cap = scanCap();
  const observedDir = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "raw",
    "observed",
  );
  mkdirSync(observedDir, { recursive: true });

  const richCollections = COLLECTION_REGISTRY.filter(
    (entry) => isClassifiable(entry.policy) && entry.richTraitKeys.length > 0,
  );
  if (richCollections.length === 0) {
    console.log("content:scan-tokens: no rich classifiable collections");
    return;
  }

  const summary: { slug: string; observed: number; scanned: number }[] = [];
  for (const entry of richCollections) {
    console.log(
      `${entry.collectionSlug}: scanning up to ${cap} tokens (contract ${entry.contractAddress})...`,
    );
    const samples = await scanCollection(entry, apiKey, cap);
    const snapshot: RawSnapshot = {
      collectionSlug: entry.collectionSlug,
      contractAddress: entry.contractAddress,
      chainId: 8453,
      source: "observed",
      samples,
    };
    const validated = RawSnapshotSchema.parse(snapshot);
    writeFileSync(
      join(observedDir, `${entry.collectionSlug}.json`),
      JSON.stringify(validated, null, 2) + "\n",
    );
    summary.push({
      slug: entry.collectionSlug,
      observed: samples.length,
      scanned: cap,
    });
    console.log(
      `  ${entry.collectionSlug}: observed ${samples.length} distinct design(s) across up to ${cap} scanned tokenId(s)`,
    );
  }

  console.log("\ncontent:scan-tokens summary:");
  for (const row of summary) {
    console.log(
      `  ${row.slug}: ${row.observed} distinct design(s) observed (${row.scanned} tokenId(s) scanned)`,
    );
  }
}

main().catch((error) => {
  console.error("content:scan-tokens failed:", error);
  process.exitCode = 1;
});
