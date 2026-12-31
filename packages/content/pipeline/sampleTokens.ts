/**
 * `content:sample-tokens` — Node script (real network I/O; excluded from
 * this package's tsconfig, same treatment `ingest.ts`/`build.ts` get).
 * Fetches real, live boosterbox records per classifiable collection from
 * the vendor's per-token RESOLVED-design endpoint —
 *
 *   GET https://build.wield.xyz/vibe/boosterbox/?contractAddress=<addr>
 *       &tokenId=<id>&chainId=8453&includeMetadata=true
 *   header: API-KEY: <key>
 *
 * — writing `raw/tokens/<slug>.json`, the ROUND-TRIP GATE's committed
 * fixture data (`__tests__/roundTrip.test.ts`, and `content:verify` via
 * `pipeline/roundTrip.ts`'s `verifyRoundTrip`).
 *
 * PHASE 2C REWRITE: this used to call the PUBLIC per-token metadata
 * endpoint (no API key, ERC-721-tokenURI-shaped response) — the shape
 * `instances/resolveInstance.ts` no longer takes as its primary input
 * (see that file's header comment: a tokenURI never carries the vendor's
 * own `computedMetadataId`, the one signal that survives a catalog
 * republish). This script now calls the SAME resolved-design endpoint
 * `apps/web`'s owner-listing fetch and `apps/match`'s
 * `resolvePending.ts` use, so the round-trip gate replays against the
 * IDENTICAL shape real resolution actually consumes.
 *
 * Candidate token ids are spread across the collection's real id space
 * rather than clustered near 1 — low-numbered ids are disproportionately
 * still unopened, and a naive `1..N` sample would produce a useless,
 * mostly-unopened fixture. `findApproxUpperBound` exponentially probes
 * for roughly how large this collection's token id space is, then
 * `spreadCandidates` lays out evenly-spaced candidate ids within it,
 * widening the spread if the first pass doesn't turn up enough opened
 * tokens.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { COLLECTION_REGISTRY, isClassifiable } from "../src/registry/index";
import type { CollectionRegistryEntry } from "../src/registry/schema";
import { objectIdBufferToHex } from "../src/vendor/objectId";
import {
  TokenSampleFileSchema,
  type TokenSampleFile,
  type TokenSample,
} from "../src/pipeline/tokenSample";

const BOOSTERBOX_URL = "https://build.wield.xyz/vibe/boosterbox/";
const FETCH_TIMEOUT_MS = 15_000;
/** A RICH collection (many distinct per-design images/traits to
 * individually cover) has a much larger space of possible resolution
 * modes than a SPARSE one (which collapses to one definition per rarity
 * regardless of which specific raw design a token actually is, so 5
 * samples already exercise every rarity most of the time) — 15 gives the
 * round-trip gate's per-collection miss-rate ceiling enough real samples
 * to be a meaningful statistic rather than noise from 1-2 unlucky picks. */
const SAMPLES_PER_RICH_COLLECTION = 15;
const SAMPLES_PER_SPARSE_COLLECTION = 5;
const MAX_UPPER_BOUND = 200_000;

interface WieldObjectId {
  buffer?: Record<string, number>;
}

interface WieldTrait {
  key?: unknown;
  value?: unknown;
}

interface WieldBoosterBoxMetadata {
  name?: unknown;
  imageUrl?: unknown;
  traits?: WieldTrait[];
  wear?: unknown;
  foil?: unknown;
}

interface WieldBoosterBox {
  rarity?: unknown;
  computedMetadataId?: WieldObjectId | string;
  metadata?: WieldBoosterBoxMetadata;
}

async function fetchBoosterBox(
  contractAddress: string,
  tokenId: number,
  apiKey: string | undefined,
): Promise<WieldBoosterBox | undefined> {
  const url = new URL(BOOSTERBOX_URL);
  url.searchParams.set("contractAddress", contractAddress);
  url.searchParams.set("tokenId", String(tokenId));
  url.searchParams.set("chainId", "8453");
  url.searchParams.set("includeMetadata", "true");
  try {
    const response = await fetch(url.toString(), {
      headers: apiKey ? { "API-KEY": apiKey } : {},
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { boosterBox?: WieldBoosterBox };
    return body.boosterBox;
  } catch {
    return undefined;
  }
}

function mapTraits(raw: WieldTrait[] | undefined): TokenSample["metadata"]["traits"] {
  if (!Array.isArray(raw)) return [];
  const traits: TokenSample["metadata"]["traits"] = [];
  for (const entry of raw) {
    if (typeof entry.key !== "string" || typeof entry.value !== "string") {
      continue;
    }
    traits.push({ key: entry.key, value: entry.value });
  }
  return traits;
}

function toTokenSample(
  tokenId: number,
  box: WieldBoosterBox,
): TokenSample | undefined {
  const rarityOnChain = typeof box.rarity === "number" ? box.rarity : 0;
  if (rarityOnChain <= 0) return undefined;
  const meta = box.metadata;
  return {
    tokenId: String(tokenId),
    rarityOnChain,
    ...(box.computedMetadataId
      ? { computedMetadataId: objectIdBufferToHex(box.computedMetadataId) }
      : {}),
    metadata: {
      ...(typeof meta?.name === "string" ? { name: meta.name } : {}),
      ...(typeof meta?.imageUrl === "string"
        ? { imageUrl: meta.imageUrl }
        : {}),
      traits: mapTraits(meta?.traits),
      ...(typeof meta?.wear === "string" ? { wear: meta.wear } : {}),
      ...(typeof meta?.foil === "string" ? { foil: meta.foil } : {}),
    },
  };
}

/** Exponential probe for an approximate upper bound on this collection's
 * token id space — doesn't need to be exact, only roughly right. */
async function findApproxUpperBound(
  contractAddress: string,
  apiKey: string | undefined,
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

function spreadCandidates(upperBound: number, count: number): number[] {
  const candidates: number[] = [];
  for (let i = 1; i <= count; i++) {
    candidates.push(Math.max(1, Math.round((i * upperBound) / (count + 1))));
  }
  return candidates;
}

function samplesTargetFor(entry: CollectionRegistryEntry): number {
  return entry.richTraitKeys.length > 0
    ? SAMPLES_PER_RICH_COLLECTION
    : SAMPLES_PER_SPARSE_COLLECTION;
}

async function collectSamples(
  entry: CollectionRegistryEntry,
  apiKey: string | undefined,
): Promise<TokenSampleFile> {
  const target = samplesTargetFor(entry);
  const upperBound = await findApproxUpperBound(entry.contractAddress, apiKey);
  console.log(`  ${entry.collectionSlug}: approx upper bound ${upperBound}`);

  const samples: TokenSample[] = [];
  const seen = new Set<number>();

  for (const spreadCount of [
    target,
    target * 2,
    target * 4,
    target * 8,
    target * 16,
  ]) {
    if (samples.length >= target) break;
    for (const candidate of spreadCandidates(upperBound, spreadCount)) {
      if (samples.length >= target) break;
      if (seen.has(candidate)) continue;
      seen.add(candidate);

      const box = await fetchBoosterBox(
        entry.contractAddress,
        candidate,
        apiKey,
      );
      if (!box) continue;
      const sample = toTokenSample(candidate, box);
      if (!sample) continue;

      samples.push(sample);
      console.log(`    #${candidate}: rarityOnChain=${sample.rarityOnChain}`);
    }
  }

  samples.sort((a, b) => Number(a.tokenId) - Number(b.tokenId));

  return {
    collectionSlug: entry.collectionSlug,
    contractAddress: entry.contractAddress,
    chainId: 8453,
    samples,
  };
}

async function main(): Promise<void> {
  const apiKey = process.env.WIELD_API_KEY;
  const tokensDir = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "raw",
    "tokens",
  );
  mkdirSync(tokensDir, { recursive: true });

  const summary: { slug: string; count: number }[] = [];

  for (const entry of COLLECTION_REGISTRY) {
    if (!isClassifiable(entry.policy)) {
      console.log(
        `${entry.collectionSlug}: skipped (registry policy is "blocked")`,
      );
      continue;
    }
    console.log(`${entry.collectionSlug}: sampling live tokens...`);
    const file = await collectSamples(entry, apiKey);
    const target = samplesTargetFor(entry);
    if (file.samples.length < target) {
      console.warn(
        `  WARNING: only found ${file.samples.length}/${target} opened samples for ${entry.collectionSlug}`,
      );
    }
    const validated = TokenSampleFileSchema.parse(file);
    writeFileSync(
      join(tokensDir, `${entry.collectionSlug}.json`),
      JSON.stringify(validated, null, 2) + "\n",
    );
    summary.push({
      slug: entry.collectionSlug,
      count: validated.samples.length,
    });
    console.log(`  wrote ${validated.samples.length} sample(s)`);
  }

  console.log("\ncontent:sample-tokens summary:");
  for (const row of summary) {
    console.log(`  ${row.slug}: ${row.count} sample(s)`);
  }
}

main().catch((error) => {
  console.error("content:sample-tokens failed:", error);
  process.exitCode = 1;
});
