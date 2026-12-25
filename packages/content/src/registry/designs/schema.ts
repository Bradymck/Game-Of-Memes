import { z } from "zod";
import { KeywordSchema, CardEffectBindingSchema } from "../../schema";

/**
 * Finding #3's "OPTIONAL reviewed per-design table" — `registry/designs/
 * <slug>.json` maps ONE rich design's picked NAME (the same slugified
 * name `classifier/designKey.ts` uses as the id's own final segment, e.g.
 * `"vibe-most-wanted/vitalik-jumpterin"` looks itself up as
 * `"vitalik-jumpterin"`) to hand-curated `keywords`/`effects`, using only
 * `@gom/engine`'s real vocabulary (validated the same way every other
 * curated JSON in this package is — through a zod schema built on
 * `../../schema`'s already engine-vocabulary-checked pieces).
 *
 * This exists specifically because `vibe-most-wanted`'s second rich
 * trait, `crime`, is 51 DISTINCT FREE-FORM SENTENCES across 54 real
 * designs (verified against the live Wield API) — not a small closed
 * vocabulary a `traitMappingRules` exact-match/wildcard lexicon rule
 * (`classifier/lexicon.ts`) could ever cover. A per-design table keyed on
 * the design's own NAME (never on the free-text `crime` value itself,
 * which never reaches an effect kind/selector/trigger/keyword — see the
 * HARD RULE) is the only way to give a specific character a specific,
 * human-reviewed effect without inventing a fake closed dictionary out of
 * flavor prose.
 *
 * May be EMPTY (`{}`) or cover only some of a collection's designs — an
 * unmapped rich design (no entry here) still gets the rarity baseline
 * keyword pool (`classify.ts`'s existing per-Creature step) and any
 * `traitMappingRules` match; it is never an error, never a placeholder
 * effect, just "this specific character has no additional curated
 * mechanic yet."
 */
export const DesignOverrideEntrySchema = z
  .object({
    keywords: z.array(KeywordSchema).optional(),
    effects: z.array(CardEffectBindingSchema).optional(),
    /** Free-text review note — why this specific design got this specific
     * mechanic. Never read by any code path. */
    notes: z.string().optional(),
  })
  .refine(
    (entry) =>
      (entry.keywords?.length ?? 0) > 0 || (entry.effects?.length ?? 0) > 0,
    {
      message:
        "designs/<slug>.json entry must set at least one of `keywords`/`effects`",
    },
  );

/** Keyed by the design's slugified NAME (the id's final path segment) —
 * never by the collection slug (that's the outer map in `registry/
 * designs/index.ts`) and never by the free-text trait that made the
 * design rich in the first place. */
export const DesignOverrideTableSchema = z.record(
  z.string().min(1),
  DesignOverrideEntrySchema,
);

export type DesignOverrideEntry = z.infer<typeof DesignOverrideEntrySchema>;
export type DesignOverrideTable = z.infer<typeof DesignOverrideTableSchema>;

export function parseDesignOverrideTable(data: unknown): DesignOverrideTable {
  return DesignOverrideTableSchema.parse(data);
}
