/**
 * `content:probe-live` — an opt-in, NETWORK-DEPENDENT script (never run
 * by CI/`content:verify` — the network-free round-trip gate replays
 * against committed `raw/tokens/<slug>.json` fixtures only) that measures
 * REAL live-token resolution coverage against whatever content is
 * currently published, independent of the committed fixtures. Answers a
 * different question than the round-trip gate: "how well does resolution
 * actually perform against tokens nobody hand-picked or committed."
 *
 * PHASE 2C: measures resolution by `computedMetadataId` (the vendor's
 * per-token RESOLVED-design endpoint,
 * `GET /vibe/boosterbox/?contractAddress=...&tokenId=...
 * &chainId=8453&includeMetadata=true`, API-KEY required) — replacing the
 * pre-Phase-2c image-URL-join probe entirely. For each RICH classifiable
 * collection: fetches N=15 RANDOM real tokens (skipping unopened/rarity-0
 * ones), resolves each through `instances/resolveInstance.ts` against
 * `loadPublishedContent()`'s CURRENT published manifest, and reports how
 * many resolved to a PUBLISHED (non-pending) definition vs. `pending`
 * (a real design `content:ingest`/`content:scan-tokens` hasn't captured
 * into the published manifest yet — never "the join is wrong", since
 * there is no join left to be wrong).
 */
import { COLLECTION_REGISTRY, isClassifiable } from "../src/registry/index";
import type { CollectionRegistryEntry } from "../src/registry/schema";
import { objectIdBufferToHex } from "../src/vendor/objectId";
import { resolveInstance } from "../src/instances/resolveInstance";
import { loadPublishedContent } from "../src/publishedContent";
import { manifestToPublishedDesignLookup } from "../src/manifest";

const BOOSTERBOX_URL = "https://build.wield.xyz/vibe/boosterbox/";
const FETCH_TIMEOUT_MS = 15_000;
const SAMPLES_PER_COLLECTION = 15;
const MAX_UPPER_BOUND = 200_000;

interface WieldObjectId {
  buffer?: Record<string, number>;
}
interface WieldTrait {
  key?: unknown;
  value?: unknown;
}
interface WieldBoosterBox {
  rarity?: unknown;
  computedMetadataId?: WieldObjectId | string;
  metadata?: {
    name?: unknown;
    imageUrl?: unknown;
    traits?: WieldTrait[];
    wear?: unknown;
    foil?: unknown;
  };
}

async function fetchBoosterBox(
  contractAddress: string,
  tokenId: number,
  apiKey: string,
): Promise<WieldBoosterBox | undefined> {
  const url = new URL(BOOSTERBOX_URL);
  url.searchParams.set("contractAddress", contractAddress);
  url.searchParams.set("tokenId", String(tokenId));
  url.searchParams.set("chainId", "8453");
  url.searchParams.set("includeMetadata", "true");
  try {
    const response = await fetch(url.toString(), {
      headers: { "API-KEY": apiKey },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { boosterBox?: WieldBoosterBox };
    return body.boosterBox;
  } catch {
    return undefined;
  }
}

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

function randomInt(maxInclusive: number): number {
  return 1 + Math.floor(Math.random() * maxInclusive);
}

function mapTraits(raw: WieldTrait[] | undefined): { key: string; value: string }[] {
  if (!Array.isArray(raw)) return [];
  const traits: { key: string; value: string }[] = [];
  for (const entry of raw) {
    if (typeof entry.key !== "string" || typeof entry.value !== "string") {
      continue;
    }
    traits.push({ key: entry.key, value: entry.value });
  }
  return traits;
}

interface ProbeCollectionResult {
  collectionSlug: string;
  sampled: number;
  resolvedPublished: number;
  pendingNoMetadata: number;
  pendingNotPublished: number;
}

async function probeCollection(
  entry: CollectionRegistryEntry,
  apiKey: string,
): Promise<ProbeCollectionResult> {
  const upperBound = await findApproxUpperBound(entry.contractAddress, apiKey);
  const content = loadPublishedContent();
  const manifest = manifestToPublishedDesignLookup(content.manifest);

  const result: ProbeCollectionResult = {
    collectionSlug: entry.collectionSlug,
    sampled: 0,
    resolvedPublished: 0,
    pendingNoMetadata: 0,
    pendingNotPublished: 0,
  };

  const seen = new Set<number>();
  let attempts = 0;
  const maxAttempts = SAMPLES_PER_COLLECTION * 40;

  while (result.sampled < SAMPLES_PER_COLLECTION && attempts < maxAttempts) {
    attempts++;
    const candidate = randomInt(upperBound);
    if (seen.has(candidate)) continue;
    seen.add(candidate);

    const box = await fetchBoosterBox(entry.contractAddress, candidate, apiKey);
    if (!box) continue;
    const rarityOnChain = typeof box.rarity === "number" ? box.rarity : 0;
    if (rarityOnChain <= 0) continue; // unopened

    const resolved = resolveInstance({
      contractAddress: entry.contractAddress,
      chainId: 8453,
      tokenId: String(candidate),
      rarityOnChain,
      computedMetadataId: box.computedMetadataId
        ? objectIdBufferToHex(box.computedMetadataId)
        : undefined,
      metadata: {
        name:
          typeof box.metadata?.name === "string" ? box.metadata.name : undefined,
        imageUrl:
          typeof box.metadata?.imageUrl === "string"
            ? box.metadata.imageUrl
            : undefined,
        traits: mapTraits(box.metadata?.traits),
        wear:
          typeof box.metadata?.wear === "string" ? box.metadata.wear : undefined,
        foil:
          typeof box.metadata?.foil === "string" ? box.metadata.foil : undefined,
      },
      registryEntry: entry,
      contentVersion: content.contentVersion,
      manifest,
    });

    result.sampled++;
    if (!resolved.ok) continue; // malformed — excluded from every bucket

    if (resolved.pendingReason === "NO_METADATA") {
      result.pendingNoMetadata++;
    } else if (!manifest.has(resolved.definitionId)) {
      result.pendingNotPublished++;
    } else {
      result.resolvedPublished++;
    }
  }

  return result;
}

function printTable(results: ProbeCollectionResult[]): void {
  console.log("\ncontent:probe-live results (live, uncurated tokens):");
  console.log(
    "  collection            sampled  published  pending(not-yet-published)  pending(no-metadata)",
  );
  for (const r of results) {
    console.log(
      `  ${r.collectionSlug.padEnd(22)} ${String(r.sampled).padStart(7)}  ${String(
        r.resolvedPublished,
      ).padStart(9)}  ${String(r.pendingNotPublished).padStart(26)}  ${String(
        r.pendingNoMetadata,
      ).padStart(19)}`,
    );
  }
}

async function main(): Promise<void> {
  const apiKey = process.env.WIELD_API_KEY;
  if (!apiKey) {
    console.error(
      "content:probe-live: WIELD_API_KEY is required (the resolved-design endpoint needs it) — nothing to do.",
    );
    process.exitCode = 1;
    return;
  }

  const richCollections = COLLECTION_REGISTRY.filter(
    (entry) => isClassifiable(entry.policy) && entry.richTraitKeys.length > 0,
  );
  if (richCollections.length === 0) {
    console.log(
      "content:probe-live: no rich classifiable collections to probe",
    );
    return;
  }

  const results: ProbeCollectionResult[] = [];
  for (const entry of richCollections) {
    console.log(
      `${entry.collectionSlug}: probing ${SAMPLES_PER_COLLECTION} random live opened tokens...`,
    );
    results.push(await probeCollection(entry, apiKey));
  }

  printTable(results);
}

main().catch((error) => {
  console.error("content:probe-live failed:", error);
  process.exitCode = 1;
});
