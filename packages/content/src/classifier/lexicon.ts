import type { CardEffectBinding, Keyword } from "@gom/engine";
import type {
  CollectionRegistryEntry,
  TraitMappingRule,
} from "../registry/schema";
import type { NormalizedAttributes } from "./normalize";

/**
 * Step 7's curated lexicon lookup: rich designs map their normalized
 * custom trait key/values through `registryEntry.traitMappingRules`.
 * "Unmapped values -> nothing" — no throw, no fallback effect, just an
 * empty result for that trait.
 *
 * `"*"` is this package's documented WILDCARD `traitValue`: a rule with
 * `traitValue: "*"` matches every value seen for its `traitKey` (used by
 * `mythic-y2kgames`'s `"game" -> Charge` mapping, which per the plan
 * applies regardless of WHICH game the trait names). A rule with a
 * concrete `traitValue` only ever matches that exact normalized value —
 * checked first, so a collection could in principle special-case one
 * value differently from its own key's wildcard rule (not used by either
 * of the two seeded rich collections today, but the precedence is
 * intentional and covered by a test).
 *
 * SAFETY: this function's only inputs into the matching decision are
 * `normalized.custom` (already sanitized by `normalize.ts` — control
 * chars/HTML stripped, clamped to 100 chars) and the registry's own
 * closed rule table (reviewed, checked-in JSON, normalized once at
 * `registry/index.ts` load time). A trait value is used ONLY as a lookup
 * key into this closed table — it is never interpolated into an effect,
 * never used as a `kind`/`op`, and an unmapped value (however hostile)
 * simply fails every comparison and contributes nothing. This is the
 * concrete implementation of the HARD RULE "a trait value must never
 * reach an effect `kind`/`op` or a keyword directly."
 */
export interface LexiconMatch {
  keywords: Keyword[];
  effects: CardEffectBinding[];
}

function ruleMatches(
  rule: TraitMappingRule,
  key: string,
  value: string,
): boolean {
  if (rule.traitKey !== key) return false;
  return rule.traitValue === "*" || rule.traitValue === value;
}

export function applyLexicon(
  normalized: NormalizedAttributes,
  registryEntry: CollectionRegistryEntry,
): LexiconMatch {
  const keywords: Keyword[] = [];
  const effects: CardEffectBinding[] = [];

  for (const [key, value] of Object.entries(normalized.custom)) {
    // Exact-value rules take precedence over a wildcard for the same key.
    const exact = registryEntry.traitMappingRules.find(
      (rule) => rule.traitValue !== "*" && ruleMatches(rule, key, value),
    );
    const matched =
      exact ??
      registryEntry.traitMappingRules.find((rule) =>
        ruleMatches(rule, key, value),
      );

    if (!matched) continue;
    if (matched.keyword && !keywords.includes(matched.keyword)) {
      keywords.push(matched.keyword);
    }
    if (matched.effect) {
      effects.push(matched.effect);
    }
  }

  return { keywords, effects };
}
