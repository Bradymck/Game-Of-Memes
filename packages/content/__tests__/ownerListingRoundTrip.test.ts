import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COLLECTION_REGISTRY } from "../src/registry/index";
import {
  TokenSampleFileSchema,
  type TokenSampleFile,
} from "../src/pipeline/tokenSample";
import { verifyOwnerListingRoundTrip } from "../src/pipeline/roundTrip";

/**
 * REVIEW FINDING #4 (MAJOR, fixed): a SECOND, permanent round-trip gate,
 * network-free, exercising the OWNER-LISTING vendor shape
 * (`raw/tokens-owner/<slug>.json`, `content:sample-owner-items`) — the
 * shape `apps/web`'s `/api/collection` read path actually consumes, and
 * the one shape finding #1's BLOCKER bug was invisible against (every
 * pre-existing round-trip/probe tool only ever exercised the PER-TOKEN
 * endpoint shape, `raw/tokens/<slug>.json`).
 *
 * Both shapes' fixtures are captured live, for the SAME token ids, from
 * a real public holder's wallet (never this project's own — see
 * `pipeline/sampleOwnerItems.ts`'s own doc comment for the capture
 * process and why the committed JSON never contains an owner address at
 * all).
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const RAW_DIR = join(__dirname, "..", "raw");
const TOKENS_DIR = join(RAW_DIR, "tokens");
const TOKENS_OWNER_DIR = join(RAW_DIR, "tokens-owner");
const CONTENT_VERSION = "0.6.0";

function loadTokenSampleFiles(dir: string): TokenSampleFile[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) =>
      TokenSampleFileSchema.parse(
        JSON.parse(readFileSync(join(dir, f), "utf8")),
      ),
    );
}

describe("owner-listing round-trip gate (review finding #4)", () => {
  const ownerListingFiles = loadTokenSampleFiles(TOKENS_OWNER_DIR);
  const tokenSampleFiles = loadTokenSampleFiles(TOKENS_DIR);

  it("has a committed raw/tokens-owner/<slug>.json for every rich collection", () => {
    const richSlugs = COLLECTION_REGISTRY.filter(
      (e) => e.richTraitKeys.length > 0,
    )
      .map((e) => e.collectionSlug)
      .sort();
    const sampledSlugs = ownerListingFiles.map((f) => f.collectionSlug).sort();
    expect(sampledSlugs).toEqual(richSlugs);
    for (const file of ownerListingFiles) {
      expect(file.samples.length).toBeGreaterThan(0);
    }
  });

  it("every owner-listing sample has a per-token counterpart committed for the SAME token id", () => {
    const perTokenKeys = new Set(
      tokenSampleFiles.flatMap((f) =>
        f.samples.map((s) => `${f.collectionSlug}:${s.tokenId}`),
      ),
    );
    for (const file of ownerListingFiles) {
      for (const sample of file.samples) {
        expect(
          perTokenKeys.has(`${file.collectionSlug}:${sample.tokenId}`),
        ).toBe(true);
      }
    }
  });

  it("the owner-listing shape and the per-token shape resolve to the IDENTICAL definitionId for the same real token", () => {
    const result = verifyOwnerListingRoundTrip({
      ownerListingFiles,
      tokenSampleFiles,
      registry: COLLECTION_REGISTRY,
      contentVersion: CONTENT_VERSION,
    });
    if (result.issues.length > 0) {
      console.error(JSON.stringify(result.issues, null, 2));
    }
    const expectedChecked = ownerListingFiles.reduce(
      (sum, f) => sum + f.samples.length,
      0,
    );
    expect(expectedChecked).toBeGreaterThan(0);
    expect(result.checked).toBe(expectedChecked);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("REGRESSION (review finding #1, BLOCKER, exercised through the gate itself): at least one committed owner-listing sample has EMPTY traits while its per-token counterpart has a REAL trait — proving this gate exercises the exact cross-shape divergence finding #1 caused, not just two shapes that happen to already agree", () => {
    const perTokenByKey = new Map(
      tokenSampleFiles.flatMap((f) =>
        f.samples.map((s) => [`${f.collectionSlug}:${s.tokenId}`, s] as const),
      ),
    );
    let foundDivergentTraits = false;
    for (const file of ownerListingFiles) {
      for (const sample of file.samples) {
        const perToken = perTokenByKey.get(
          `${file.collectionSlug}:${sample.tokenId}`,
        );
        if (
          sample.metadata.traits.length === 0 &&
          (perToken?.metadata.traits.length ?? 0) > 0
        ) {
          foundDivergentTraits = true;
        }
      }
    }
    expect(foundDivergentTraits).toBe(true);
  });
});
