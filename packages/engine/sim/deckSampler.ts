import { fisherYates } from "../src/rng";
import type { Rng } from "../src/rng";
import type { CardDefinition } from "../src/types/cards";

/**
 * Builds one legal, seeded 30-card deck from a definition pool: 2 copies
 * max per definition, 1 per Legendary/Mythic — the plan's own simplified
 * stand-in for `packages/content`'s real deck rule (`packages/content`
 * additionally exempts "generic"/collapsed definitions from any per-id cap
 * at all; that distinction doesn't exist yet for `sim/fixtures/vanillaSet`,
 * a fixed set of always-unique, always-"rich" definitions, so every
 * definition here is capped).
 *
 * Builds a flat pool containing exactly `cap(def)` copies of every
 * definition's id, shuffles it with the seeded `rng` (the SAME
 * `fisherYates` the engine's own `createMatch` uses — no second shuffle
 * implementation), then takes the first `size` ids. Every definition can
 * appear at most its own cap's worth of times in the result by
 * construction (the pool itself never contains more copies than the cap
 * allows), so no post-hoc cap-checking pass is needed.
 */
export function capFor(def: CardDefinition): number {
  return def.rarity === "Legendary" || def.rarity === "Mythic" ? 1 : 2;
}

export function sampleDeck(
  definitions: CardDefinition[],
  size: number,
  rng: Rng,
): string[] {
  const pool: string[] = [];
  for (const def of definitions) {
    const cap = capFor(def);
    for (let i = 0; i < cap; i++) pool.push(def.id);
  }

  if (pool.length < size) {
    throw new Error(
      `deckSampler.sampleDeck: fixture set too small to build a legal ${size}-card deck ` +
        `(definitions provide at most ${pool.length} legal copies total under the 2-per-common/rare/epic, ` +
        `1-per-legendary/mythic cap) — add more definitions to sim/fixtures/vanillaSet.ts.`,
    );
  }

  return fisherYates(pool, rng).slice(0, size);
}
