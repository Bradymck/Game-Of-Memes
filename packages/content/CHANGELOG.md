# Changelog

All notable changes to `@gom/content`'s generated content are recorded here.

## 0.2.0 — 2026-09-17T20:31:30.025Z

**Full re-ingest — every collection rebuilt from real, complete data.** An
independent reviewer verified the live Wield Classic bulk endpoint
(`GET /vibe/boosterbox/contractAddress/{address}/all-metadata`) exists and
returns every design directly; the previous content version (0.1.0)
believed no such endpoint existed and shipped a partial content set built
from on-chain token sampling (up to 25 tokens/collection) plus one
fabricated fixture (`based-kids`). This version:

  - Replaces `pipeline/ingest.ts` entirely: pulls the FULL design catalog
    per collection from the real endpoint (111/40/10/54/20/20/1000 designs
    for based-kids/mythic-y2kgames/unalike-faces/vibe-most-wanted/
    the-cartel/jbm-ohio-city/rotten-riches — matching the verified live
    counts exactly). Deletes the on-chain tokenId-scan sampler and the
    fabricated `based-kids` fixture.
  - Corrects the registry: `vibe-most-wanted` is rich (`name`+`crime`,
    real free-form flavor text) and `jbm-ohio-city` is generic/sparse —
    the OPPOSITE of what 0.1.0's registry claimed. `mythic-y2kgames`'s
    `game` lexicon is now a closed dictionary of the 6 real observed
    values (was a wildcard). `rotten-riches` gets a reviewed
    `editionOverride` for its 5 real one-of-one designs.
  - Fixes design-key identity: rich designs are keyed on their picked NAME
    alone (finding #3) — a free-form second trait like `crime` can no
    longer fragment one character into many ids. A pipeline-level
    disambiguation suffix (from each design's own stable Wield id, never
    a tokenId) prevents the opposite failure — multiple genuinely
    different designs sharing one picked name (verified: `mythic-y2kgames`
    has 40 distinct designs across only 6 distinct `game` values)
    silently collapsing into too few definitions.
  - Fixes the sparse Spell/Artifact roll to guarantee a type mix per
    collection instead of a per-rarity coin flip that could (and did,
    for `the-cartel`) land every rarity on the same type.
  - Coverage: 123 definitions across 7 collections (was 19) — every
    design in every collection is now represented (sparse designs
    collapse by rarity as intended; rich designs are one-per-design).
  - Manifest art fields renamed `pinnedImage` -> `sourceImageUrl` +
    `pinned: false`: this content version records source image URLs, it
    does not re-host/pin them (see `manifest.ts`).

  - based-kids: 5 definition(s), checksum 8b554b1def1e4111
  - mythic-y2kgames: 40 definition(s), checksum 84a290283440d478
  - unalike-faces: 5 definition(s), checksum 3dcf4478d17baff0
  - vibe-most-wanted: 54 definition(s), checksum 717d0456ad9f8862
  - the-cartel: 5 definition(s), checksum 719394956d25f581
  - jbm-ohio-city: 5 definition(s), checksum 3e2a95357092846d
  - rotten-riches: 9 definition(s), checksum 359af79a5ab23ce8
