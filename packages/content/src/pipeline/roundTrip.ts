import type { CardDefinition } from "@gom/engine";
import type { CollectionRegistryEntry } from "../registry/schema";
import { resolveInstance } from "../instances/resolveInstance";
import type { RawTokenMetadata } from "../instances/resolveInstance";
import { normalizeAttributes } from "../classifier/normalize";
import { classify } from "../classifier/classify";
import { canonicalizeImageUrl } from "../classifier/imageUrl";
import type { ContentManifest } from "../manifest";
import { manifestToPublishedDesignLookup } from "../manifest";
import type { RawSnapshot } from "./rawSnapshot";
import type { TokenSampleFile } from "./tokenSample";

/**
 * The ROUND-TRIP GATE (mandatory, permanent per the review findings):
 * replays `resolveInstance` — the SAME function real wallet resolution
 * uses — against real, committed, live tokenURI samples
 * (`raw/tokens/<slug>.json`, `pipeline/sampleTokens.ts`) and asserts every
 * one resolves to a definitionId that actually exists in generated
 * content and isn't `pending`. Exported as a pure function (no file I/O)
 * so BOTH `__tests__/roundTrip.test.ts` (vitest) and the top-level
 * `pipeline/verify.ts` CLI script (`content:verify`) run the identical
 * check — a future content change that breaks the join fails the BUILD,
 * not just a manually-run test.
 */

export interface RoundTripIssue {
  collectionSlug: string;
  tokenId: string;
  message: string;
}

export interface RoundTripResult {
  ok: boolean;
  issues: RoundTripIssue[];
  checked: number;
}

/** A token explicitly acknowledged to have no real design match — per the
 * round-trip gate's own hard rule, this can NEVER be used to silently
 * skip a sample; `verifyRoundTrip` still asserts each listed entry really
 * IS unresolved, so a stale whitelist entry (the design got ingested
 * since) is itself reported as an issue rather than masking a real fix. */
export interface KnownAbsentEntry {
  collectionSlug: string;
  tokenId: string;
  reason: string;
}

export interface VerifyRoundTripInput {
  tokenSampleFiles: readonly TokenSampleFile[];
  registry: readonly CollectionRegistryEntry[];
  manifest: ContentManifest;
  generatedBySlug: Record<string, CardDefinition[]>;
  rawSnapshots: Record<string, RawSnapshot>;
  contentVersion: string;
  knownAbsent?: readonly KnownAbsentEntry[];
}

function keyOf(collectionSlug: string, tokenId: string): string {
  return `${collectionSlug}:${tokenId}`;
}

export function verifyRoundTrip(input: VerifyRoundTripInput): RoundTripResult {
  const issues: RoundTripIssue[] = [];
  let checked = 0;

  const registryBySlug = new Map(
    input.registry.map((entry) => [entry.collectionSlug, entry]),
  );
  const lookup = manifestToPublishedDesignLookup(input.manifest);
  const definitionsById = new Map<string, CardDefinition>();
  for (const definitions of Object.values(input.generatedBySlug)) {
    for (const definition of definitions) {
      definitionsById.set(definition.id, definition);
    }
  }
  const knownAbsentByKey = new Map(
    (input.knownAbsent ?? []).map((entry) => [
      keyOf(entry.collectionSlug, entry.tokenId),
      entry,
    ]),
  );

  for (const file of input.tokenSampleFiles) {
    const registryEntry = registryBySlug.get(file.collectionSlug);
    if (!registryEntry) {
      issues.push({
        collectionSlug: file.collectionSlug,
        tokenId: "*",
        message: `no registry entry for collection "${file.collectionSlug}"`,
      });
      continue;
    }

    for (const sample of file.samples) {
      checked++;
      const known = knownAbsentByKey.get(
        keyOf(file.collectionSlug, sample.tokenId),
      );

      const result = resolveInstance({
        rawTokenUriJson: sample.metadata,
        contractAddress: registryEntry.contractAddress,
        chainId: 8453,
        tokenId: sample.tokenId,
        registryEntry,
        contentVersion: input.contentVersion,
        manifest: lookup,
      });

      const resolvedCleanly =
        result.ok &&
        !result.pendingReason &&
        definitionsById.has(result.definitionId);

      if (known) {
        if (resolvedCleanly) {
          issues.push({
            collectionSlug: file.collectionSlug,
            tokenId: sample.tokenId,
            message: `listed as knownAbsent ("${known.reason}") but actually resolved cleanly to "${
              (result as { definitionId: string }).definitionId
            }" — remove this whitelist entry or investigate a regression`,
          });
        }
        continue;
      }

      if (!resolvedCleanly) {
        const detail = result.ok
          ? `resolved to "${result.definitionId}" but ${
              result.pendingReason
                ? `is pending (${result.pendingReason})`
                : "that id doesn't exist in generated content"
            }`
          : `resolveInstance failed: [${result.code}] ${result.reason}`;
        issues.push({
          collectionSlug: file.collectionSlug,
          tokenId: sample.tokenId,
          message: detail,
        });
        continue;
      }

      // Rich collections only: the resolved definition's name must match
      // the design the token's own image actually points to.
      // Cross-checked by independently classifying the RAW design row
      // whose canonical imageUrl equals the token's own canonical image —
      // never by re-deriving anything from the token's own (impoverished)
      // attributes.
      if (registryEntry.richTraitKeys.length === 0 || !result.ok) continue;

      const raw = input.rawSnapshots[file.collectionSlug];
      const meta = sample.metadata as RawTokenMetadata;
      const rawImage =
        typeof meta.image === "string"
          ? meta.image
          : typeof meta.imageUrl === "string"
            ? meta.imageUrl
            : undefined;
      const canonicalImage = rawImage
        ? canonicalizeImageUrl(rawImage)
        : undefined;
      const rawDesign = raw?.samples.find(
        (s) =>
          s.imageUrl && canonicalizeImageUrl(s.imageUrl) === canonicalImage,
      );
      if (!rawDesign) {
        issues.push({
          collectionSlug: file.collectionSlug,
          tokenId: sample.tokenId,
          message:
            "rich collection token resolved cleanly but its image doesn't match any raw design row (cannot cross-check name)",
        });
        continue;
      }

      const expectedDefinition = definitionsById.get(result.definitionId)!;
      const normalized = normalizeAttributes([
        { trait_type: "Rarity", value: rawDesign.rarity },
        ...rawDesign.traits.map((t) => ({
          trait_type: t.key,
          value: t.value,
        })),
      ]);
      const independentlyClassified = classify(normalized, registryEntry, {
        displayName: rawDesign.name,
        image: rawDesign.imageUrl,
      });
      if (independentlyClassified.name !== expectedDefinition.name) {
        issues.push({
          collectionSlug: file.collectionSlug,
          tokenId: sample.tokenId,
          message: `resolved definition name "${expectedDefinition.name}" does not match the design its image points to ("${independentlyClassified.name}")`,
        });
      }
    }
  }

  return { ok: issues.length === 0, issues, checked };
}
