/**
 * `content:ingest` — Node script (real network I/O; excluded from this
 * package's `tsconfig.json` typecheck, same treatment `packages/engine/
 * scripts/make-golden.ts` and `packages/ai/sim/cli.ts` get). Samples each
 * registered collection's ON-CHAIN token metadata directly (`viem`
 * multicall against the exact `PACK_ABI` `apps/web/app/api/cards/
 * route.ts` already uses — `getTokenRarity` to find opened tokens,
 * `tokenURI` + a JSON fetch for their metadata) and writes a raw snapshot
 * per collection to `raw/<slug>.json`.
 *
 * WHY on-chain sampling instead of a Wield "all-metadata" bulk endpoint:
 * the task brief describes one, but no such endpoint could be found
 * (every guessed path 404s — `GET /vibe/boosterbox/contractAddress/
 * {address}` is the only confirmed-working Wield read, and it returns
 * collection-level info, not a card-design listing). `apps/web`'s own
 * production read path (`app/api/cards/route.ts`) never called such an
 * endpoint either — it always went straight to on-chain `tokenURI`. This
 * script does the same, for real: sampling token IDs, keeping ones with
 * on-chain `getTokenRarity() > 0`, and fetching each one's real tokenURI
 * JSON metadata. `WIELD_API_KEY` is read (never printed) only to log
 * whether it's present — it's not required for on-chain sampling and
 * nothing in this script sends it anywhere.
 *
 * No owner addresses anywhere in this flow (tokenIds are scanned by
 * range, never by wallet) — the raw snapshot this writes never contains
 * one, satisfying the "no owner addresses" HARD RULE by construction.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";

import { COLLECTION_REGISTRY, isClassifiable } from "../src/registry/index";
import type { CollectionRegistryEntry } from "../src/registry/schema";
import { PACK_ABI, ipfsToHttp } from "../src/chain/index";
import {
  RawSnapshotSchema,
  type RawSnapshot,
  type RawTokenSample,
} from "../src/pipeline/rawSnapshot";
import { FIXTURE_SAMPLES } from "./fixtures/rawSamples";

/**
 * `GOM_BASE_RPC_URL` (explicit override) > an Alchemy Base mainnet RPC
 * built from `ALCHEMY_API_KEY` (an existing Keychain secret already
 * documented for game-project use, `security find-generic-password -a
 * openclaw -s alchemy-api-key -w`, read into this env var the same
 * never-printed, never-written-to-disk way `WIELD_API_KEY` is) > the free
 * public `mainnet.base.org` endpoint. The public endpoint alone proved
 * too rate-limited for a `multicall` batch during this stage's own
 * pipeline run (every call in every batch came back `"failure"` under
 * load, while individual `readContract` calls against the same RPC
 * succeeded — a public-endpoint capacity issue, not a contract/ABI bug);
 * Alchemy's endpoint handled the exact same batched calls reliably.
 */
const RPC_URL =
  process.env.GOM_BASE_RPC_URL ??
  (process.env.ALCHEMY_API_KEY
    ? `https://base-mainnet.g.alchemy.com/v2/${process.env.ALCHEMY_API_KEY}`
    : "https://mainnet.base.org");
const SCAN_RANGE = 300;
const SCAN_CHUNK = 25;
const SAMPLE_TARGET = 25;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 3;

const client = createPublicClient({ chain: base, transport: http(RPC_URL) });

async function withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const backoffMs = 500 * attempt;
      console.warn(
        `  retry ${attempt}/${MAX_RETRIES} for ${label} after ${backoffMs}ms (${String(error).slice(0, 120)})`,
      );
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw lastError;
}

async function findOpenedTokenIds(
  contractAddress: `0x${string}`,
  scanRange: number,
  target: number,
): Promise<number[]> {
  const found: number[] = [];
  for (
    let start = 1;
    start <= scanRange && found.length < target;
    start += SCAN_CHUNK
  ) {
    const ids = Array.from(
      { length: Math.min(SCAN_CHUNK, scanRange - start + 1) },
      (_, i) => start + i,
    );
    const calls = ids.map((id) => ({
      address: contractAddress,
      abi: PACK_ABI,
      functionName: "getTokenRarity" as const,
      args: [BigInt(id)] as const,
    }));
    const results = await withRetry(`getTokenRarity[${start}..]`, () =>
      client.multicall({ contracts: calls, allowFailure: true }),
    );
    for (let i = 0; i < ids.length; i++) {
      const r = results[i];
      if (r && r.status === "success" && Number(r.result[0]) > 0) {
        found.push(ids[i]!);
        if (found.length >= target) break;
      }
    }
  }
  return found;
}

async function fetchSamples(
  contractAddress: `0x${string}`,
  tokenIds: number[],
): Promise<RawTokenSample[]> {
  const uriCalls = tokenIds.map((id) => ({
    address: contractAddress,
    abi: PACK_ABI,
    functionName: "tokenURI" as const,
    args: [BigInt(id)] as const,
  }));
  const uriResults = await withRetry("tokenURI batch", () =>
    client.multicall({ contracts: uriCalls, allowFailure: true }),
  );

  const samples: RawTokenSample[] = [];
  for (let i = 0; i < tokenIds.length; i++) {
    const result = uriResults[i];
    if (!result || result.status !== "success") continue;
    try {
      const httpUri = ipfsToHttp(result.result);
      const response = await fetch(httpUri, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) continue;
      const meta = (await response.json()) as {
        name?: unknown;
        image?: unknown;
        attributes?: unknown;
      };
      samples.push({
        tokenId: String(tokenIds[i]),
        ...(typeof meta.name === "string" ? { name: meta.name } : {}),
        ...(typeof meta.image === "string" ? { image: meta.image } : {}),
        attributes: Array.isArray(meta.attributes)
          ? (meta.attributes as Record<string, unknown>[])
          : [],
      });
    } catch (error) {
      console.warn(
        `  tokenId ${tokenIds[i]}: metadata fetch failed (${String(error).slice(0, 120)})`,
      );
    }
  }
  return samples;
}

async function ingestLive(
  entry: CollectionRegistryEntry,
): Promise<RawSnapshot | undefined> {
  const contractAddress = entry.contractAddress as `0x${string}`;
  const openedIds = await findOpenedTokenIds(
    contractAddress,
    SCAN_RANGE,
    SAMPLE_TARGET,
  );
  if (openedIds.length === 0) return undefined;
  const samples = await fetchSamples(contractAddress, openedIds);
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
  const wieldKey = process.env.WIELD_API_KEY;
  console.log(
    `WIELD_API_KEY: ${wieldKey ? "found (not required for on-chain sampling)" : "MISSING"}`,
  );
  // Never print `RPC_URL` itself when it embeds `ALCHEMY_API_KEY` — log
  // only which source was used.
  const rpcSource = process.env.GOM_BASE_RPC_URL
    ? "GOM_BASE_RPC_URL override"
    : process.env.ALCHEMY_API_KEY
      ? "Alchemy (ALCHEMY_API_KEY)"
      : "public mainnet.base.org";
  console.log(`RPC: ${rpcSource}`);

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
      `${entry.collectionSlug}: scanning on-chain (contract ${entry.contractAddress})...`,
    );
    let snapshot: RawSnapshot | undefined;
    try {
      snapshot = await ingestLive(entry);
    } catch (error) {
      console.warn(
        `${entry.collectionSlug}: live ingest failed entirely (${String(error).slice(0, 200)})`,
      );
    }

    if (!snapshot) {
      const existingPath = join(rawDir, `${entry.collectionSlug}.json`);
      if (existsSync(existingPath)) {
        console.log(
          `${entry.collectionSlug}: live sampling found nothing new — keeping existing raw/${entry.collectionSlug}.json unchanged`,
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
          `${entry.collectionSlug}: no live samples and no fixture available — skipping`,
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
      `${entry.collectionSlug}: wrote ${validated.samples.length} sample(s) (source=${validated.source})`,
    );
  }

  console.log("\ningest summary:");
  for (const row of summary) {
    console.log(`  ${row.slug}: ${row.count} sample(s), source=${row.source}`);
  }
}

main().catch((error) => {
  console.error("ingest failed:", error);
  process.exitCode = 1;
});
