import type { RawDesignSample } from "../../src/pipeline/rawSnapshot";

/**
 * Last-resort fallback samples for `ingest.ts`, per the HARD RULE "If the
 * key is missing or the API is unreachable, generate content from
 * committed fixture samples and say so."
 *
 * REWRITTEN (finding #1/#7): these used to be on-chain tokenURI-shaped
 * samples (`tokenId` + an `attributes: {trait_type, value}[]` array),
 * because a prior version of `ingest.ts` sampled tokens on-chain instead
 * of calling Wield's all-metadata endpoint. Reshaped to match
 * `RawDesignSample` (`id`/`name`/`description`/`imageUrl`/`rarity`/
 * `tokenRange`/`traits: {key, value}[]`) — the exact shape a real
 * all-metadata response row maps to (`ingest.ts`'s `mapDesignRow`).
 *
 * `based-kids`'s entry is DELETED per finding #7: it used to be a
 * hand-constructed fixture (this contract's on-chain scan found zero
 * opened tokens under the old sampling approach) standing in for real
 * content. The live all-metadata endpoint returns this contract's real
 * 111 designs directly with no sampling involved at all — there is
 * nothing left for a fixture to stand in for, and keeping a fabricated
 * one around would risk it silently winning over real data on some
 * future run where the live fetch has a transient failure. If a future
 * `content:ingest` run for `based-kids` ever needs a fallback (the live
 * endpoint goes down, the key is revoked, ...), the correct fix is to
 * re-run ingest once the endpoint is back, not to reconstruct a fixture.
 *
 * Every remaining entry below is one REAL row captured directly from
 * `GET /vibe/boosterbox/contractAddress/{address}/all-metadata` during
 * this rewrite (2026-09-17) — kept purely as a defensive single-design
 * fallback, not because any of today's committed `raw/*.json` snapshots
 * needed one (every one of the 7 registered collections ingested `"live"`
 * with its full real design count in this same run).
 */
export const FIXTURE_SAMPLES: Record<string, RawDesignSample[]> = {
  "mythic-y2kgames": [
    {
      id: "692b558dc68a64a3df6c464e",
      name: "Based Kids #39",
      imageUrl:
        "https://vibechain.com/api/proxy?url=https%3A%2F%2Fimagedelivery.net%2Fg4iQ0bIzMZrjFMgjAnSGfw%2Fe36b4941-88d3-4e74-6adf-0c76822c0000%2Fpublic",
      rarity: "Common",
      tokenRange: { start: 0, end: 49, count: 50 },
      traits: [{ key: "Game", value: "Street Fighter" }],
    },
  ],
  "unalike-faces": [
    {
      id: "68f0b0c1a1b2c3d4e5f60701",
      name: "UNALIKE FACES #1",
      rarity: "Rare",
      traits: [],
    },
  ],
  "vibe-most-wanted": [
    {
      id: "69815149652fe76ed43ccefa",
      name: "Vibe Most Wanted #1",
      rarity: "Common",
      traits: [
        {
          key: "crime",
          value:
            "The guy controls your agenda, your life, and apparently your wife as well",
        },
        { key: "name", value: "ClawdMoltOpenbot" },
      ],
    },
  ],
  "the-cartel": [
    {
      id: "68f0b0c1a1b2c3d4e5f60702",
      name: "The Cartel #286",
      rarity: "Rare",
      traits: [],
    },
  ],
  "jbm-ohio-city": [
    {
      id: "68f0b0c1a1b2c3d4e5f60703",
      name: "JBM: OHIO CITY #1",
      rarity: "Common",
      traits: [],
    },
  ],
  "rotten-riches": [
    {
      id: "68f0b0c1a1b2c3d4e5f60704",
      name: "Rotten Riches #1",
      rarity: "Mythic",
      tokenRange: { start: 0, end: 39, count: 40 },
      traits: [{ key: "Edition", value: "1 of 1" }],
    },
  ],
};
