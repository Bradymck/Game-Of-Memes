/**
 * `content:sample-tokens` — Node script (real network I/O; excluded from
 * this package's tsconfig, same treatment `ingest.ts`/`build.ts` get).
 * Fetches 5 REAL, live tokenURI JSON blobs per classifiable collection
 * from Wield's PUBLIC per-token metadata endpoint —
 *
 *   GET https://build.wield.xyz/vibe/boosterbox/metadata/<slug>/<tokenId>
 *
 * — verified live: no API key needed (unlike `ingest.ts`'s bulk
 * all-metadata endpoint), and this is the exact shape/URL a real wallet's
 * `tokenURI()` call resolves to and `resolveInstance` is built to
 * consume. Writes `raw/tokens/<slug>.json` — the ROUND-TRIP GATE's
 * committed fixture data (`__tests__/roundTrip.test.ts`, and
 * `content:verify` via `pipeline/roundTrip.ts`'s `verifyRoundTrip`).
 *
 * Candidate token ids are spread across the collection's real id space
 * rather than clustered near 1: verified live that low-numbered ids for
 * `based-kids`/`unalike-faces` are disproportionately still "Unopened"
 * (not a playable card — finding NEW-4), so a naive `1..5` sample would
 * have produced an all-Unopened, useless fixture for those collections.
 * `findApproxUpperBound` exponentially probes for roughly how large this
 * collection's token id space is (doesn't need to be exact), then
 * `spreadCandidates` lays out evenly-spaced candidate ids within it,
 * widening the spread (more candidates, closer together) if the first
 * pass doesn't turn up 5 opened tokens.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { COLLECTION_REGISTRY, isClassifiable } from "../src/registry/index";
import type { CollectionRegistryEntry } from "../src/registry/schema";
import {
  TokenSampleFileSchema,
  type TokenSampleFile,
} from "../src/pipeline/tokenSample";

const METADATA_BASE_URL = "https://build.wield.xyz/vibe/boosterbox/metadata";
const FETCH_TIMEOUT_MS = 15_000;
/**
 * Finding #4(c): widened from a flat 5 for every collection. A RICH
 * collection (many distinct per-design images to individually cover) has
 * a much larger space of possible join-miss modes than a SPARSE one
 * (which collapses to one definition per rarity regardless of which
 * specific raw design a token actually is, so 5 samples already exercise
 * every rarity most of the time) — 15 gives the round-trip gate's
 * finding #4(d) per-collection miss-rate ceiling enough real samples to
 * be a meaningful statistic rather than noise from 1-2 unlucky picks.
 */
const SAMPLES_PER_RICH_COLLECTION = 15;
const SAMPLES_PER_SPARSE_COLLECTION = 5;
const MAX_UPPER_BOUND = 200_000;

async function fetchTokenMetadata(
  slug: string,
  tokenId: number,
): Promise<Record<string, unknown> | undefined> {
  const url = `${METADATA_BASE_URL}/${slug}/${tokenId}`;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null || !("attributes" in body)) {
      return undefined;
    }
    return body as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function extractRarity(metadata: Record<string, unknown>): string | undefined {
  const attributes = metadata.attributes;
  if (!Array.isArray(attributes)) return undefined;
  for (const attr of attributes) {
    if (
      attr &&
      typeof attr === "object" &&
      (attr as Record<string, unknown>).trait_type === "Rarity"
    ) {
      const value = (attr as Record<string, unknown>).value;
      return typeof value === "string" ? value : undefined;
    }
  }
  return undefined;
}

/** Exponential probe for an approximate upper bound on this collection's
 * token id space — stops at the last id that still returned real
 * metadata before one 404'd/errored. Doesn't need to be exact; it only
 * needs to be roughly right so candidate ids spread across the REAL
 * range instead of clustering near 1. */
async function findApproxUpperBound(slug: string): Promise<number> {
  let lastGood = 1;
  let probe = 1;
  while (probe <= MAX_UPPER_BOUND) {
    const metadata = await fetchTokenMetadata(slug, probe);
    if (!metadata) break;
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

/** Finding #4(c): 15 for a rich collection, 5 for a sparse one — see the
 * constants' own doc comments above. */
function samplesTargetFor(entry: CollectionRegistryEntry): number {
  return entry.richTraitKeys.length > 0
    ? SAMPLES_PER_RICH_COLLECTION
    : SAMPLES_PER_SPARSE_COLLECTION;
}

async function collectSamples(
  entry: CollectionRegistryEntry,
): Promise<TokenSampleFile> {
  const target = samplesTargetFor(entry);
  const upperBound = await findApproxUpperBound(entry.collectionSlug);
  console.log(`  ${entry.collectionSlug}: approx upper bound ${upperBound}`);

  const samples: { tokenId: string; metadata: Record<string, unknown> }[] = [];
  const seen = new Set<number>();

  // Widening spread ladder: a first coarse pass, then finer passes if it
  // didn't turn up enough opened (non-Unopened) tokens.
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

      const metadata = await fetchTokenMetadata(
        entry.collectionSlug,
        candidate,
      );
      if (!metadata) continue;
      const rarity = extractRarity(metadata);
      if (!rarity || rarity.toLowerCase() === "unopened") continue;

      samples.push({ tokenId: String(candidate), metadata });
      console.log(`    #${candidate}: ${rarity}`);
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
    const file = await collectSamples(entry);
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
