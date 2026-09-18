/**
 * `content:probe-live` — finding #4(a): an opt-in, NETWORK-DEPENDENT
 * script (never run by CI/`content:verify` — see finding #11's own doc
 * comment on that separation) that measures REAL live-token join
 * coverage against whatever content is currently published, independent
 * of the committed `raw/tokens/<slug>.json` fixtures the round-trip gate
 * replays. Answers a different question than the round-trip gate: "how
 * well does the join actually perform against tokens nobody hand-picked
 * or committed" — the round-trip gate can only ever be as honest as its
 * own fixture selection, so this exists to spot-check against fresh,
 * uncurated reality on demand (a re-ingest cadence document in
 * `STATE.md` names when to actually run this).
 *
 * For each RICH classifiable collection (`richTraitKeys.length > 0` —
 * sparse collections always resolve via their own deterministic generic
 * id and have nothing interesting to probe): fetches N=15 RANDOM opened
 * (non-`"Unopened"`) tokens via Wield's PUBLIC per-token metadata
 * endpoint (no API key — same endpoint `sampleTokens.ts` uses), resolves
 * each through `resolveInstance` against `loadPublishedContent()`'s
 * CURRENT published manifest, and prints a per-collection breakdown by
 * `ResolvedVia` (`image` / `range` / pending) plus a token-level-name
 * column — always 0 today; see `instances/resolveInstance.ts`'s finding
 * #4(b) doc comment for why a name-based secondary match was
 * investigated against real live data and found inapplicable to any of
 * the 7 registered collections, not merely unimplemented.
 */
import { COLLECTION_REGISTRY, isClassifiable } from "../src/registry/index";
import type { CollectionRegistryEntry } from "../src/registry/schema";
import { resolveInstance } from "../src/instances/resolveInstance";
import { loadPublishedContent } from "../src/publishedContent";
import { manifestToPublishedDesignLookup } from "../src/manifest";

const METADATA_BASE_URL = "https://build.wield.xyz/vibe/boosterbox/metadata";
const FETCH_TIMEOUT_MS = 15_000;
const SAMPLES_PER_COLLECTION = 15;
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

/** Same exponential-probe approach as `sampleTokens.ts` — doesn't need to
 * be exact, only roughly right so random picks land in the real token id
 * space instead of mostly 404ing. */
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

function randomInt(maxInclusive: number): number {
  return 1 + Math.floor(Math.random() * maxInclusive);
}

interface ProbeCollectionResult {
  collectionSlug: string;
  sampled: number;
  resolvedByImage: number;
  /** Always 0 — see `instances/resolveInstance.ts`'s finding #4(b) doc
   * comment for why a token-level-name secondary match was investigated
   * against real live data and found to have no real data to act on for
   * any of the 7 registered collections (never merely unimplemented). */
  resolvedByName: number;
  /** Finding #4(b)'s guarded range fallback NEVER becomes a real
   * resolution (see `resolveInstance.ts`'s header comment) — this counts
   * tokens where a rarity-agreeing range candidate existed but was
   * correctly left `pending` rather than trusted, so the honest
   * live-coverage gap is visible without silently reporting a likely-
   * wrong resolution as a win. */
  pendingWithRangeCandidate: number;
  /** No image match and no rarity-agreeing range candidate either — a
   * genuine, uncataloged or unrecoverable design. */
  pendingNoMatch: number;
}

async function probeCollection(
  entry: CollectionRegistryEntry,
): Promise<ProbeCollectionResult> {
  const upperBound = await findApproxUpperBound(entry.collectionSlug);
  const content = loadPublishedContent();
  const manifest = manifestToPublishedDesignLookup(content.manifest);

  const result: ProbeCollectionResult = {
    collectionSlug: entry.collectionSlug,
    sampled: 0,
    resolvedByImage: 0,
    resolvedByName: 0,
    pendingWithRangeCandidate: 0,
    pendingNoMatch: 0,
  };

  const seen = new Set<number>();
  let attempts = 0;
  // Generous attempt budget: random picks can repeatedly land on
  // Unopened/404 candidates before finding SAMPLES_PER_COLLECTION real
  // opened tokens, especially for a young collection.
  const maxAttempts = SAMPLES_PER_COLLECTION * 40;

  while (result.sampled < SAMPLES_PER_COLLECTION && attempts < maxAttempts) {
    attempts++;
    const candidate = randomInt(upperBound);
    if (seen.has(candidate)) continue;
    seen.add(candidate);

    const metadata = await fetchTokenMetadata(entry.collectionSlug, candidate);
    if (!metadata) continue;
    const rarity = extractRarity(metadata);
    if (!rarity || rarity.toLowerCase() === "unopened") continue;

    const resolved = resolveInstance({
      rawTokenUriJson: metadata,
      contractAddress: entry.contractAddress,
      chainId: 8453,
      tokenId: String(candidate),
      registryEntry: entry,
      contentVersion: content.contentVersion,
      manifest,
    });

    result.sampled++;
    if (!resolved.ok) {
      // A resolveInstance FAILURE (malformed metadata, unopened) isn't
      // "pending" — it's excluded from the classifier entirely. Real
      // opened tokens practically never hit this once `rarity` above is
      // already a real value, but stay honest rather than silently
      // dropping it from every bucket.
      continue;
    }
    if (resolved.pendingReason === "RANGE_CANDIDATE_UNVERIFIED") {
      result.pendingWithRangeCandidate++;
    } else if (resolved.pendingReason === "NO_DESIGN_MATCH") {
      result.pendingNoMatch++;
    } else if (resolved.resolvedVia === "image") {
      result.resolvedByImage++;
    }
  }

  return result;
}

function printTable(results: ProbeCollectionResult[]): void {
  console.log("\ncontent:probe-live results (live, uncurated tokens):");
  console.log(
    "  collection            sampled  by-image  by-name  pending(range-cand)  pending(no-match)",
  );
  for (const r of results) {
    console.log(
      `  ${r.collectionSlug.padEnd(22)} ${String(r.sampled).padStart(7)}  ${String(
        r.resolvedByImage,
      ).padStart(8)}  ${String(r.resolvedByName).padStart(7)}  ${String(
        r.pendingWithRangeCandidate,
      ).padStart(19)}  ${String(r.pendingNoMatch).padStart(18)}`,
    );
  }
}

async function main(): Promise<void> {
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
    results.push(await probeCollection(entry));
  }

  printTable(results);
}

main().catch((error) => {
  console.error("content:probe-live failed:", error);
  process.exitCode = 1;
});
