import vibeMostWanted from "./vibe-most-wanted.json";
import { DesignOverrideTableSchema, type DesignOverrideEntry } from "./schema";

/**
 * Loads + validates every collection's `registry/designs/<slug>.json`
 * per-design override table (see `./schema.ts`'s doc comment for what
 * this is and why it exists). A collection with no file here simply has
 * no table — `getDesignOverride` returns `undefined` for every lookup
 * against it, identical to a design with no entry in a table that DOES
 * exist. Only collections whose rich identity is keyed on a
 * free-form-text-adjacent trait (today: `vibe-most-wanted`, rich on
 * `name`+`crime`) need one at all; `mythic-y2kgames` (rich on the small
 * closed `game` vocabulary) is fully served by
 * `traitMappingRules`/`classifier/lexicon.ts` and has no file here.
 *
 * `vibe-most-wanted.json` ships EMPTY (`{}`) in this content version —
 * per finding #3, this table "may be empty or partial"; curating a
 * specific mechanic for each of the real 54 characters' free-form
 * `crime` flavor text is a human-review task tracked separately (see
 * `STATE.md`), not something to guess at here. Every unmapped design
 * still gets a fully valid, playable Creature (rarity keyword pool +
 * any `traitMappingRules` match) — an empty table is not a placeholder,
 * it is the correct, honest "no additional curated mechanic yet" state.
 */
const RAW_TABLES: Record<string, unknown> = {
  "vibe-most-wanted": vibeMostWanted,
};

function loadDesignOverrideTables(): Record<
  string,
  Record<string, DesignOverrideEntry>
> {
  const out: Record<string, Record<string, DesignOverrideEntry>> = {};
  for (const [slug, raw] of Object.entries(RAW_TABLES)) {
    out[slug] = DesignOverrideTableSchema.parse(raw);
  }
  return out;
}

const DESIGN_OVERRIDE_TABLES = loadDesignOverrideTables();

/** `designNameSlug` is the design id's final path segment (e.g. for id
 * `"vibe-most-wanted/vitalik-jumpterin"`, pass `"vitalik-jumpterin"`) —
 * `classify.ts` derives this from the same `designKey`/`pickDesignName`
 * call it already makes for the id itself, never a second independent
 * slugification. */
export function getDesignOverride(
  collectionSlug: string,
  designNameSlug: string,
): DesignOverrideEntry | undefined {
  return DESIGN_OVERRIDE_TABLES[collectionSlug]?.[designNameSlug];
}

export {
  DesignOverrideEntrySchema,
  DesignOverrideTableSchema,
  parseDesignOverrideTable,
} from "./schema";
export type { DesignOverrideEntry, DesignOverrideTable } from "./schema";
