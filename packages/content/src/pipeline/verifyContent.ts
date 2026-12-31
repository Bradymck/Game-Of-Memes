import type { CardDefinition, EffectPrimitive } from "@gom/engine";
import {
  EFFECT_KINDS,
  TRIGGER_KINDS,
  SELECTOR_KINDS,
  KEYWORDS,
} from "@gom/engine";
import { CardDefinitionSchema } from "../schema";
import type { CollectionRegistryEntry } from "../registry/schema";
import { buildContent } from "./buildContent";
import type { RawSnapshot } from "./rawSnapshot";
import { stableStringify } from "./stableStringify";

/**
 * Per the plan's pipeline step: "verify.ts (zod-validate all, vocabulary
 * check against engine unions, lexicon safety scan for injection
 * patterns, determinism check by rebuilding into a temp dir and
 * diffing)". This module is the pure, in-memory half of that (zod +
 * vocabulary + lexicon scan + a same-process determinism re-run); the
 * top-level `pipeline/verify.ts` Node script additionally re-runs the
 * build into an actual temp directory and diffs the written files
 * byte-for-byte, per the literal "temp dir" instruction.
 */
export interface VerifyIssue {
  scope: "schema" | "vocabulary" | "lexicon" | "determinism";
  id?: string;
  message: string;
}

export interface VerifyResult {
  ok: boolean;
  issues: VerifyIssue[];
}

/**
 * REWRITTEN (finding #10): this used to hand-copy the engine's effect-kind
 * union into a local `KNOWN_EFFECT_KINDS` array and check ONLY effect
 * kinds — a trigger kind, a selector kind, or a keyword could all drift
 * from `@gom/engine`'s real vocabulary (a typo, a stale copy after the
 * engine added/renamed something) with zero vocabulary-scope coverage
 * here; the zod schema check right below already re-validates the SHAPE
 * (and, transitively, catches most drift), but finding #10 specifically
 * asks this walk to validate the vocabulary independently, the same
 * "don't just trust whatever produced this JSON went through the schema"
 * posture `verifyDefinition`'s own doc comment already describes for
 * effect kinds. `EFFECT_KINDS`/`TRIGGER_KINDS`/`SELECTOR_KINDS`/
 * `KEYWORDS` are `@gom/engine`'s own additive exports (`packages/engine/
 * src/types/{effects,cards}.ts`) — the same arrays engine's own
 * compile-time `AssertExactMembers` check pins to its real union types —
 * so this walk can never silently drift from the engine again the way
 * the hand-copied list could.
 */
function walkEffectVocabulary(
  effect: EffectPrimitive,
  definitionId: string,
  issues: VerifyIssue[],
): void {
  if (!EFFECT_KINDS.includes(effect.kind)) {
    issues.push({
      scope: "vocabulary",
      id: definitionId,
      message: `unknown effect primitive kind "${effect.kind}"`,
    });
    return;
  }
  if ("selector" in effect && !SELECTOR_KINDS.includes(effect.selector.kind)) {
    issues.push({
      scope: "vocabulary",
      id: definitionId,
      message: `unknown target selector kind "${effect.selector.kind}"`,
    });
  }
  if (effect.kind === "sequence") {
    for (const inner of effect.effects) {
      walkEffectVocabulary(inner, definitionId, issues);
    }
  }
}

/**
 * Re-validates every already-classified definition against
 * `CardDefinitionSchema` (zod) AND independently walks its effect tree
 * and keyword/trigger vocabulary confirming every kind is one
 * `@gom/engine` actually exports — the schema check alone already
 * enforces this (it's typed against the engine's own union), but this
 * walk is what lets `verify.ts` catch a definition that reached
 * `generated/*.json` some OTHER way than `classify()` (a hand-edit, a
 * merge conflict resolution, a future pipeline bug) without needing to
 * trust that whatever produced it went through the schema at all.
 */
function verifyDefinition(
  definition: CardDefinition,
  issues: VerifyIssue[],
): void {
  const result = CardDefinitionSchema.safeParse(definition);
  if (!result.success) {
    issues.push({
      scope: "schema",
      id: definition.id,
      message: result.error.issues.map((i) => i.message).join("; "),
    });
    return;
  }
  for (const keyword of definition.keywords) {
    if (!KEYWORDS.includes(keyword)) {
      issues.push({
        scope: "vocabulary",
        id: definition.id,
        message: `unknown keyword "${keyword}"`,
      });
    }
  }
  for (const binding of definition.effects) {
    if (!TRIGGER_KINDS.includes(binding.trigger.kind)) {
      issues.push({
        scope: "vocabulary",
        id: definition.id,
        message: `unknown trigger kind "${binding.trigger.kind}"`,
      });
    }
    walkEffectVocabulary(binding.effect, definition.id, issues);
  }
}

const HOSTILE_PATTERN = /[<>{}]|[\x00-\x1F\x7F]/;

/**
 * Scans every registry entry's curated `traitMappingRules` for a
 * `traitKey`/`traitValue` that looks like it was never actually
 * sanitized (control chars, HTML angle brackets, stray braces) — a
 * defense-in-depth check on the REGISTRY data itself (hand-authored,
 * reviewed JSON), independent of `normalize.ts`'s own runtime
 * sanitization of live trait values. Per the HARD RULE "a trait value
 * must never reach an effect `kind`/`op` or a keyword directly" —
 * `lexicon.ts`'s `applyLexicon` only ever uses a trait value as an
 * opaque lookup key/value pair, never interpolated, so there is no
 * INJECTION vector into this package's own generated output; this scan
 * exists to catch a reviewed rule that was itself authored carelessly
 * (e.g. pasted directly from unsanitized upstream metadata) before it
 * ships.
 */
function scanLexiconSafety(
  registry: readonly CollectionRegistryEntry[],
  issues: VerifyIssue[],
): void {
  for (const entry of registry) {
    for (const rule of entry.traitMappingRules) {
      if (
        HOSTILE_PATTERN.test(rule.traitKey) ||
        HOSTILE_PATTERN.test(rule.traitValue)
      ) {
        issues.push({
          scope: "lexicon",
          id: `${entry.collectionSlug}:${rule.traitKey}=${rule.traitValue}`,
          message:
            "traitMappingRules entry contains unsanitized-looking characters",
        });
      }
    }
  }
}

export interface VerifyContentInput {
  generatedBySlug: Record<string, CardDefinition[]>;
  registry: readonly CollectionRegistryEntry[];
  rawSnapshots: Record<string, RawSnapshot>;
  /** Phase 2c: `raw/observed/<slug>.json` snapshots — see
   * `buildContent.ts`'s header comment. Passed through unchanged to the
   * in-memory determinism rebuild below so it exercises the SAME union
   * a real `content:build` run does. */
  observedSnapshots?: Record<string, RawSnapshot>;
  contentVersion: string;
}

export function verifyContent(input: VerifyContentInput): VerifyResult {
  const issues: VerifyIssue[] = [];

  for (const definitions of Object.values(input.generatedBySlug)) {
    for (const definition of definitions) verifyDefinition(definition, issues);
  }

  scanLexiconSafety(input.registry, issues);

  // Determinism: rebuilding from the SAME raw snapshots must reproduce
  // byte-identical (via stableStringify) output. The top-level
  // `pipeline/verify.ts` script additionally does this against real
  // files in an actual temp directory; this in-memory rerun catches a
  // regression the instant a test calls `verifyContent`, with no file
  // I/O required.
  const rebuilt = buildContent({
    rawSnapshots: input.rawSnapshots,
    observedSnapshots: input.observedSnapshots,
    registry: input.registry,
    contentVersion: input.contentVersion,
  });
  for (const [slug, definitions] of Object.entries(input.generatedBySlug)) {
    const rebuiltDefinitions = rebuilt.generatedBySlug[slug] ?? [];
    if (stableStringify(definitions) !== stableStringify(rebuiltDefinitions)) {
      issues.push({
        scope: "determinism",
        id: slug,
        message:
          "rebuilding from the same raw snapshot did not reproduce identical output",
      });
    }
  }

  return { ok: issues.length === 0, issues };
}
