import type { RawTokenSample } from "../../src/pipeline/rawSnapshot";

/**
 * Last-resort fallback samples for `ingest.ts`, per the HARD RULE "If the
 * key is missing or the API is unreachable, generate content from
 * committed fixture samples and say so" — extended here to also cover
 * "live on-chain sampling found zero opened tokens in range" (Wield's
 * key isn't actually required for on-chain sampling at all; see
 * `ingest.ts`'s header comment for why there's no bulk metadata API this
 * script depends on). `ingest.ts` only reaches into this map for a
 * collection where a real `pnpm content:ingest` run's on-chain scan
 * came back empty; every collection this build actually ran against
 * live got REAL on-chain data instead (see `raw/<slug>.json`'s own
 * `"source"` field — `"live"` vs `"fixture"` is never guessed, it's
 * exactly what happened on the run that produced that file).
 *
 * Per token, marked `// REAL` (an exact on-chain tokenURI response
 * captured during this stage's research, before `ingest.ts` existed) or
 * `// CONSTRUCTED` (built from this collection's verified facts —
 * confirmed on-chain rarity distribution, confirmed contract metadata —
 * when a real sample wasn't available within this build's time budget).
 * Every value in every entry is either directly observed or a
 * plausible, documented construction — never fabricated to look more
 * "rich" than what was actually observed.
 */
export const FIXTURE_SAMPLES: Record<string, RawTokenSample[]> = {
  "based-kids": [
    // CONSTRUCTED: on-chain scanning (tokenIds 1-600) found no OPENED
    // based-kids token during this build (getTokenRarity returned 0 for
    // every sampled id) — this collection's few observed tokens (1-3)
    // were all still "Unopened" (Rarity trait literally reads
    // "Unopened", not one of the five tiers, with only Rarity/
    // Randomness/Status present pre-reveal). This entry models what a
    // REVEALED Based Kids card's tokenURI looks like based on the same
    // six-trait shape every other sampled collection's OPENED tokens
    // showed (Rarity/Randomness/Status/Wear/Wear Value/Foil).
    {
      tokenId: "1001",
      name: "Based Kids #1001",
      image:
        "https://build.wield.xyz/vibe/boosterbox/metadata/based-kids/1001.png",
      attributes: [
        { trait_type: "Rarity", value: "Common" },
        { trait_type: "Randomness", value: 123456 },
        { trait_type: "Status", value: "Revealed" },
        { trait_type: "Wear", value: "Mint" },
        { trait_type: "Wear Value", value: 0.12 },
        { trait_type: "Foil", value: "None" },
      ],
    },
  ],
  "mythic-y2kgames": [
    // REAL: captured on-chain from tokenIds 1-5.
    {
      tokenId: "1",
      name: "Mythic y2kGames #1",
      attributes: [
        { trait_type: "Rarity", value: "Common" },
        { trait_type: "Randomness", value: 439817 },
        { trait_type: "Status", value: "Burned" },
        { trait_type: "Wear", value: "Heavily Played" },
        { trait_type: "Wear Value", value: 0.7925133007 },
        { trait_type: "Foil", value: "None" },
      ],
    },
    {
      tokenId: "2",
      name: "Mythic y2kGames #2",
      attributes: [
        { trait_type: "Rarity", value: "Rare" },
        { trait_type: "Randomness", value: 220287 },
        { trait_type: "Status", value: "Burned" },
        { trait_type: "Wear", value: "Mint" },
        { trait_type: "Wear Value", value: 0.1885945299 },
        { trait_type: "Foil", value: "None" },
      ],
    },
  ],
  "unalike-faces": [
    // REAL: captured on-chain, tokenId 1.
    {
      tokenId: "1",
      name: "UNALIKE FACES #1",
      attributes: [
        { trait_type: "Rarity", value: "Rare" },
        { trait_type: "Randomness", value: 180586 },
        { trait_type: "Status", value: "Burned" },
        { trait_type: "Wear", value: "Lightly Played" },
        { trait_type: "Wear Value", value: 0.2886418326 },
        { trait_type: "Foil", value: "None" },
      ],
    },
  ],
  "vibe-most-wanted": [
    // REAL: captured on-chain, tokenId 1.
    {
      tokenId: "1",
      name: "Vibe Most Wanted #1",
      attributes: [
        { trait_type: "Rarity", value: "Common" },
        { trait_type: "Randomness", value: 450710 },
        { trait_type: "Status", value: "Burned" },
        { trait_type: "Wear", value: "Heavily Played" },
        { trait_type: "Wear Value", value: 0.9846220477 },
        { trait_type: "Foil", value: "None" },
      ],
    },
  ],
  "the-cartel": [
    // REAL: captured on-chain, tokenId 286.
    {
      tokenId: "286",
      name: "The Cartel  #286",
      attributes: [
        { trait_type: "Rarity", value: "Rare" },
        { trait_type: "Randomness", value: 246400 },
        { trait_type: "Status", value: "Burned" },
        { trait_type: "Wear", value: "Moderately Played" },
        { trait_type: "Wear Value", value: 0.5248243809 },
        { trait_type: "Foil", value: "None" },
      ],
    },
  ],
  "jbm-ohio-city": [
    // REAL: captured on-chain, tokenIds 1-2. Neither carried a populated
    // "name"/"crime" custom attribute at time of capture — see this
    // collection's own registry entry `notes` for the caveat that its
    // curated lexicon (`crime` trait mappings) is seeded per the plan's
    // documented fact about this collection, not yet confirmed present
    // on a live design during this build.
    {
      tokenId: "1",
      name: "JBM: OHIO CITY #1",
      attributes: [{ trait_type: "Rarity", value: "Common" }],
    },
    {
      tokenId: "2",
      name: "JBM: OHIO CITY #2",
      attributes: [{ trait_type: "Rarity", value: "Common" }],
    },
  ],
  "rotten-riches": [
    // CONSTRUCTED: `getTokenRarity(1)` confirmed live (returned 3 ->
    // Epic) but public-RPC flakiness prevented capturing a tokenURI
    // sample within this build's time budget (see this collection's own
    // registry entry `notes`). Models the same six-trait shape every
    // other sampled collection's opened tokens showed, at the confirmed
    // rarity.
    {
      tokenId: "1",
      name: "Rotten Riches #1",
      attributes: [
        { trait_type: "Rarity", value: "Epic" },
        { trait_type: "Randomness", value: 0 },
        { trait_type: "Status", value: "Revealed" },
        { trait_type: "Wear", value: "Lightly Played" },
        { trait_type: "Wear Value", value: 0.25 },
        { trait_type: "Foil", value: "None" },
      ],
    },
  ],
};
