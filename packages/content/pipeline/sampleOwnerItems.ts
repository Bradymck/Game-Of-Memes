/**
 * `content:sample-owner-items` — Node script (real network I/O; excluded
 * from this package's tsconfig, same treatment `sampleTokens.ts`/
 * `ingest.ts`/`build.ts` get). Review finding #4 (MAJOR): captures real
 * OWNER-LISTING-shaped samples per rich collection — the vendor shape
 * `apps/web`'s `/api/collection` read path actually consumes
 * (`GET /vibe/boosterbox/owner/{owner}?chainId=8453&includeMetadata=true`)
 * — into `raw/tokens-owner/<slug>.json`, so the permanent round-trip gate
 * (`verifyOwnerListingRoundTrip`, `pipeline/roundTrip.ts`) has real data
 * to replay against instead of only ever exercising the PER-TOKEN
 * endpoint shape (`sampleTokens.ts`'s `raw/tokens/<slug>.json`) — the gap
 * finding #1's BLOCKER bug hid inside for as long as it did, since no
 * committed fixture or gate ever exercised the owner-listing shape at
 * all.
 *
 * Process (documented per this stage's identity-safety rule — never this
 * project's own wallet, and the real holder address is NEVER written to
 * any committed file): for each classifiable RICH collection, probe
 * candidate token ids (spread across the collection's real id range,
 * same `findApproxUpperBound`/`spreadCandidates` approach
 * `sampleTokens.ts` already uses) via the PER-TOKEN endpoint until one
 * resolves to a currently-open, non-burned token; read that token's
 * `owner` field (present on the per-token response — a real, public
 * collector's wallet, discovered by probing the public API, never this
 * project's own); then call the OWNER-LISTING endpoint for that address
 * and keep up to `SAMPLES_PER_COLLECTION` of its opened items. The
 * committed OUTPUT (`TokenSampleFile`) never includes an owner address
 * field at all — `resolveInstance`'s round-trip replay only needs
 * `tokenId`/`rarityOnChain`/`computedMetadataId`/`metadata`, so there is
 * nothing to redact in the committed fixture itself; the "replace the
 * owner address with a fixture address" step is about this SCRIPT's own
 * console output/logs, never the committed JSON.
 *
 * For the round-trip gate's cross-shape comparison to mean anything, a
 * caller should also run `content:sample-tokens` (or already have
 * `raw/tokens/<slug>.json` committed) for the SAME token ids this script
 * captures — `verifyOwnerListingRoundTrip` reports a hard issue for any
 * owner-listing sample with no per-token counterpart, exactly so a
 * one-sided fixture update can never silently pass.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { COLLECTION_REGISTRY } from "../src/registry/index";
import type { CollectionRegistryEntry } from "../src/registry/schema";
import { objectIdBufferToHex } from "../src/vendor/objectId";
import {
  TokenSampleFileSchema,
  type TokenSampleFile,
  type TokenSample,
} from "../src/pipeline/tokenSample";

const BOOSTERBOX_URL = "https://build.wield.xyz/vibe/boosterbox/";
const OWNER_LISTING_URL = "https://build.wield.xyz/vibe/boosterbox/owner/";
const FETCH_TIMEOUT_MS = 15_000;
const SAMPLES_PER_COLLECTION = 5;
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
  tokenId?: unknown;
  rarity?: unknown;
  status?: unknown;
  owner?: unknown;
  computedMetadataId?: WieldObjectId | string;
  metadata?: WieldBoosterBoxMetadata;
}

async function fetchJson<T>(
  url: URL,
  apiKey: string | undefined,
): Promise<T | undefined> {
  try {
    const response = await fetch(url.toString(), {
      headers: apiKey ? { "API-KEY": apiKey } : {},
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    return (await response.json()) as T;
  } catch {
    return undefined;
  }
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
  const body = await fetchJson<{ boosterBox?: WieldBoosterBox }>(url, apiKey);
  return body?.boosterBox;
}

async function fetchOwnerListing(
  owner: string,
  contractAddress: string,
  apiKey: string | undefined,
): Promise<WieldBoosterBox[]> {
  const url = new URL(OWNER_LISTING_URL + owner);
  url.searchParams.set("chainId", "8453");
  url.searchParams.set("includeMetadata", "true");
  url.searchParams.set("contractAddress", contractAddress);
  const body = await fetchJson<{ boxes?: WieldBoosterBox[] }>(url, apiKey);
  return body?.boxes ?? [];
}

function mapTraits(
  raw: WieldTrait[] | undefined,
): TokenSample["metadata"]["traits"] {
  if (!Array.isArray(raw)) return [];
  const traits: TokenSample["metadata"]["traits"] = [];
  for (const entry of raw) {
    if (typeof entry.key === "string" && typeof entry.value === "string") {
      traits.push({ key: entry.key, value: entry.value });
    }
  }
  return traits;
}

function toTokenSample(box: WieldBoosterBox): TokenSample | undefined {
  const rarityOnChain = typeof box.rarity === "number" ? box.rarity : 0;
  const tokenId = typeof box.tokenId === "number" ? box.tokenId : undefined;
  if (rarityOnChain <= 0 || tokenId === undefined) return undefined;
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

/** Same exponential-probe approach `sampleTokens.ts` uses — doesn't need
 * to be exact, only roughly right, and only used to find ONE currently-
 * open token to discover a real owner from. */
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

/** Finds a real, currently-open, non-burned token's owner address —
 * discovered by probing the public per-token endpoint, never a hardcoded
 * or this-project's-own address. Returns `undefined` if nothing opened
 * turns up within the probe budget (this script degrades gracefully:
 * that collection's owner-listing fixture is simply left unwritten this
 * run rather than failing the whole script). */
async function findRealOpenOwner(
  entry: CollectionRegistryEntry,
  apiKey: string | undefined,
): Promise<string | undefined> {
  const upperBound = await findApproxUpperBound(entry.contractAddress, apiKey);
  for (const spreadCount of [10, 20, 40, 80]) {
    for (const candidate of spreadCandidates(upperBound, spreadCount)) {
      const box = await fetchBoosterBox(
        entry.contractAddress,
        candidate,
        apiKey,
      );
      if (
        box &&
        typeof box.rarity === "number" &&
        box.rarity > 0 &&
        box.status !== "burned" &&
        typeof box.owner === "string"
      ) {
        return box.owner;
      }
    }
  }
  return undefined;
}

async function collectOwnerSamples(
  entry: CollectionRegistryEntry,
  apiKey: string | undefined,
): Promise<TokenSampleFile | undefined> {
  const owner = await findRealOpenOwner(entry, apiKey);
  if (!owner) {
    console.warn(
      `  ${entry.collectionSlug}: no currently-open, non-burned token found within the probe budget — skipped this run`,
    );
    return undefined;
  }
  // Logged locally only, never written to a committed file — this
  // script's own console output is not a fixture.
  console.log(
    `  ${entry.collectionSlug}: found a real open owner (redacted in committed output)`,
  );

  const boxes = await fetchOwnerListing(owner, entry.contractAddress, apiKey);
  const samples: TokenSample[] = [];
  for (const box of boxes) {
    if (samples.length >= SAMPLES_PER_COLLECTION) break;
    const sample = toTokenSample(box);
    if (sample) samples.push(sample);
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
  const outDir = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "raw",
    "tokens-owner",
  );
  mkdirSync(outDir, { recursive: true });

  const summary: { slug: string; count: number }[] = [];

  for (const entry of COLLECTION_REGISTRY) {
    if (entry.richTraitKeys.length === 0) {
      // Sparse collections never need this — identity is rarity alone,
      // never a function of which vendor shape resolved it.
      continue;
    }
    console.log(`${entry.collectionSlug}: sampling owner-listing items...`);
    const file = await collectOwnerSamples(entry, apiKey);
    if (!file) continue;
    if (file.samples.length === 0) {
      console.warn(
        `  WARNING: 0 opened owner-listing items found for ${entry.collectionSlug}`,
      );
      continue;
    }
    const validated = TokenSampleFileSchema.parse(file);
    writeFileSync(
      join(outDir, `${entry.collectionSlug}.json`),
      JSON.stringify(validated, null, 2) + "\n",
    );
    summary.push({
      slug: entry.collectionSlug,
      count: validated.samples.length,
    });
    console.log(`  wrote ${validated.samples.length} sample(s)`);
  }

  console.log("\ncontent:sample-owner-items summary:");
  for (const row of summary) {
    console.log(`  ${row.slug}: ${row.count} sample(s)`);
  }
  console.log(
    "\nReminder: run content:sample-tokens too (or confirm raw/tokens/<slug>.json already covers these token ids) — verifyOwnerListingRoundTrip requires a per-token counterpart for every owner-listing sample.",
  );
}

main().catch((error) => {
  console.error("content:sample-owner-items failed:", error);
  process.exitCode = 1;
});
