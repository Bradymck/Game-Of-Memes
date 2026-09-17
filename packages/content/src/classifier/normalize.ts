import type { Rarity } from "@gom/engine";

/**
 * Step 1 of the plan's classifier ("Normalize: lowercase keys, trim, strip
 * control/HTML, clamp 100 chars. Split standard six vs custom traits.").
 * Trait values are ATTACKER-CONTROLLED strings (an NFT's on-chain
 * metadata, or whatever a compromised/malicious tokenURI host serves) —
 * every value here is sanitized before it can reach anything else in this
 * package, per the HARD RULE: "a trait value must never reach an effect
 * `kind`/`op` or a keyword directly." Every downstream lookup
 * (`designKey.ts`, `lexicon.ts`) matches against these SANITIZED strings
 * only, through closed-dictionary rule tables — never through
 * interpolation, `eval`, or dynamic property access keyed directly by a
 * raw trait value.
 */

export interface RawAttribute {
  trait_type?: unknown;
  value?: unknown;
  [key: string]: unknown;
}

const STANDARD_TRAIT_TYPES = new Set([
  "rarity",
  "randomness",
  "status",
  "wear",
  "wear value",
  "foil",
]);

const RARITY_BY_STRING: Record<string, Rarity> = {
  common: "Common",
  rare: "Rare",
  epic: "Epic",
  legendary: "Legendary",
  mythic: "Mythic",
};

const MAX_TRAIT_LENGTH = 100;

/** Strips ASCII control characters and HTML tags, trims, and clamps to
 * `MAX_TRAIT_LENGTH` — the one sanitizer every trait key/value passes
 * through before this module does anything else with it. */
export function sanitizeTraitString(raw: unknown): string {
  const asString = typeof raw === "string" ? raw : String(raw ?? "");
  return asString
    .replace(/[\x00-\x1F\x7F]/g, "")
    .replace(/<[^>]*>/g, "")
    .trim()
    .slice(0, MAX_TRAIT_LENGTH);
}

export interface NormalizedAttributes {
  /** `undefined` when the source metadata had no valid/recognized
   * `Rarity` attribute — callers (the classifier, `resolveInstance`) must
   * treat this as "cannot classify", never silently default a rarity. */
  rarity?: Rarity;
  /**
   * The sanitized, lowercased `Rarity` attribute VALUE verbatim, recorded
   * independently of whether it mapped to a real `Rarity` above — e.g.
   * `"unopened"` for a not-yet-revealed VibeMarket token (a real,
   * observed value on live tokenURIs; ground truth: "Some tokens return
   * Rarity 'Unopened'"). `rarity` above stays `undefined` for that case
   * (there is no 6th engine rarity tier), but callers that need to tell
   * "this token just isn't opened yet" apart from "this metadata is
   * malformed/unrecognized" (finding NEW-4 — `resolveInstance` rejects an
   * unopened token with its own `UNOPENED` reason, not a generic
   * no-rarity failure) need the raw string, not just the mapped enum.
   * `undefined` only when no `Rarity` attribute was present at all. */
  rarityRaw?: string;
  wear?: string;
  wearValue?: number;
  foil?: string;
  status?: string;
  /**
   * The `Randomness` attribute's numeric value — VibeMarket's on-chain VRF
   * seed component, `0..999,999`, verified live to be the SAME space a
   * design's own `tokenRange` (from Wield's all-metadata endpoint) weights
   * partition. Previously dropped entirely ("read by nobody downstream");
   * finding NEW-1 reads it as one half of `resolveInstance`'s join index
   * (a token's `Randomness` falls in exactly one design's `tokenRange`
   * interval), so it's captured here now. `undefined` when absent or not
   * a finite number — never a guessed `0` (which is also a real, valid
   * Randomness value, distinct from "missing").
   */
  randomness?: number;
  /** Normalized (lowercased, trimmed, sanitized) custom trait key ->
   * sanitized value. Empty object for a sparse design. */
  custom: Record<string, string>;
}

/**
 * `normalizeAttributes` takes the raw `attributes` array a tokenURI's JSON
 * metadata carries (VibeMarket's `{trait_type, value}[]` shape) and
 * produces the sanitized, split view every other classifier module reads.
 * Never throws on malformed input — an attribute missing `trait_type`, a
 * non-object array entry, or a duplicate key are all real possibilities
 * for hostile/malformed metadata and are simply skipped/overwritten
 * (last-write-wins for a duplicate key), never a crash that would take
 * down a whole ingest/build run over one bad design.
 */
export function normalizeAttributes(
  attributes: readonly unknown[] | undefined | null,
): NormalizedAttributes {
  const result: NormalizedAttributes = { custom: {} };
  if (!Array.isArray(attributes)) return result;

  for (const raw of attributes) {
    if (typeof raw !== "object" || raw === null) continue;
    const attr = raw as RawAttribute;
    if (typeof attr.trait_type !== "string") continue;

    const key = sanitizeTraitString(attr.trait_type).toLowerCase();
    if (key.length === 0) continue;

    if (STANDARD_TRAIT_TYPES.has(key)) {
      switch (key) {
        case "rarity": {
          const rarityKey = sanitizeTraitString(attr.value).toLowerCase();
          result.rarityRaw = rarityKey;
          result.rarity = RARITY_BY_STRING[rarityKey];
          break;
        }
        case "wear":
          result.wear = sanitizeTraitString(attr.value);
          break;
        case "wear value": {
          const numeric =
            typeof attr.value === "number" ? attr.value : Number(attr.value);
          if (Number.isFinite(numeric)) result.wearValue = numeric;
          break;
        }
        case "foil":
          result.foil = sanitizeTraitString(attr.value);
          break;
        case "status":
          result.status = sanitizeTraitString(attr.value);
          break;
        case "randomness": {
          // REWRITTEN (finding NEW-1): this used to be dropped entirely
          // ("read by nobody downstream, it's the on-chain VRF seed
          // component, not gameplay data") — true when this was written,
          // false now that `resolveInstance` needs it to map a live
          // token's Randomness value into the design whose `tokenRange`
          // interval contains it. `attr.value` is a real `number` on live
          // tokenURIs (verified: `{"trait_type":"Randomness","value":
          // 439817,"display_type":"number"}`), not a string like every
          // other attribute here, so this reads the numeric value
          // directly rather than routing it through
          // `sanitizeTraitString`.
          const numeric =
            typeof attr.value === "number" ? attr.value : Number(attr.value);
          if (Number.isFinite(numeric)) result.randomness = numeric;
          break;
        }
        default:
          break;
      }
      continue;
    }

    // Lowercased too (not just trimmed/stripped) — NOT literally what the
    // plan's step 1 text says ("lowercase keys"), but required for
    // `lexicon.ts`'s exact-match lookup against `registry/index.ts`'s
    // own lowercased `traitMappingRules` to actually fire on real mixed-
    // case on-chain trait values ("Arson" must match a rule authored as
    // "arson") — a case-sensitive custom-trait comparison would silently
    // never match anything. `designKey.ts`'s rich-design name slugifies
    // separately regardless, so lowercasing here doesn't lose any
    // display-facing capitalization (that comes from the raw tokenURI
    // `name` field, never from `normalized.custom`).
    const value = sanitizeTraitString(attr.value).toLowerCase();
    if (value.length === 0) continue;
    result.custom[key] = value;
  }

  return result;
}
