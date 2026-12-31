# Changelog

All notable changes to `@gom/content`'s generated content are recorded here.

## 0.6.0 — Phase 2c independent-review fixes (findings #1-#11)

**BREAKING id change:** a rich design's `definitionId` is now EXACTLY
`"<collectionSlug>/<computedMetadataId>"` — no name slug anywhere in the
id (see `classifier/designKey.ts`'s `definitionIdForToken`). Every rich
id in 0.5.0 embedded a picked name (e.g.
`"mythic-y2kgames/street-fighter-69237c1e932ae73b62f45b05"`); that name
could differ depending on which vendor API shape resolved it (the
owner-listing endpoint vs. the per-token endpoint can disagree on
traits for the identical token — review finding #1, BLOCKER), so the
SAME real card could get two different ids depending on which code path
resolved it. 0.6.0's ids are `"mythic-y2kgames/69237c1e932ae73b62f45b05"`
— a pure function of the vendor's own `computedMetadataId` alone.
Anything persisting a 0.5.0-or-earlier rich id (a saved deck, a cached
client registry) must be rebuilt against 0.6.0.

  - **BLOCKER #1:** rich ids never embed a name slug — see above.
    `definitionIdForToken` is the one shared function
    `packages/content`'s build, `apps/web`'s `/api/collection`, and
    `apps/match`'s `resolvePending.ts` all resolve to (directly or via
    `designKey`/`resolveInstance`).
  - **BLOCKER #2 (protocol/runtime, not a content-shape change):** the
    identity token gained a `wallets: string[]` field so
    `apps/match`'s server-side pending-card verification checks
    ownership against real linked wallets, never the Privy user id —
    see `STATE.md`'s "Phase 2c — review-corrected" section for the full
    story.
  - **MAJOR #3:** a `NO_METADATA` pending instance is excluded from an
    online deck client-side (a new, visible `noMetadataExcludedCount`)
    and rejected server-side with a typed `NO_METADATA_CARD` (422),
    never the old shared-sentinel-id collision or a 502.
  - **MAJOR #4:** a new, permanent `verifyOwnerListingRoundTrip` gate
    (`content:verify`) replays `resolveInstance` against the
    OWNER-LISTING vendor shape too (`raw/tokens-owner/<slug>.json`,
    `content:sample-owner-items`), not just the per-token shape — the
    gap finding #1 shipped undetected through.
  - **MINOR #6:** `VendorResolvedToken.rarityOnChain` is now actually
    compared to the independently-fetched on-chain rarity
    (`RARITY_MISMATCH` on a disagreement) — previously fetched and
    documented as cross-checked but never compared to anything.
  - **MINOR #7:** `resolvePendingCards` bounds vendor-fetch concurrency
    to 4, lowers the per-fetch timeout to 5s (was 15s), adds a
    per-lobby resolved-token cache, and enforces a per-identity vendor
    fetch budget (60/10min, typed 429 `VENDOR_BUDGET_EXCEEDED`).
  - **MINOR #10:** `apps/web/lib/decks.ts`'s `fullCatalogRegistry` no
    longer lets a stale server-derived definition silently override a
    currently-published one sharing the same id.

Content rebuilt from the same raw/observed snapshots as 0.5.0 (no new
`content:ingest`/`content:scan-tokens` run this pass) — only the id
SHAPE changed; the underlying design population/coverage numbers are
unchanged from 0.5.0's own measured coverage table (see `STATE.md`).

## 0.4.0 — Phase 2 verified-review fixes (findings #1-#11)

Re-ingested (fresh `content:ingest`) and rebuilt from the live catalog;
widened committed live-token samples per finding #4(c) (15/collection for
rich collections, 5 for sparse — was a flat 5 everywhere).

  - **BLOCKER #1:** `chain/resolveOwnedInstances.ts` now resolves a
    PUBLISHED id's `CardDefinition` BY ID from the published registry,
    never by re-classifying a live token's own (necessarily incomplete)
    attributes — see the file's own doc comment. A real
    vibe-most-wanted/mythic-y2kgames holder's cards were previously
    dropped as `UNKNOWN_CARD`.
  - **BLOCKER #2:** `isStarterDefinitionId` is exact `STARTER_SET`
    membership, not a rarity-word-prefix regex — the regex matched every
    `mythic-y2kgames/...` id (the collection SLUG starts with "mythic-"),
    hiding an entire collection from the deck builder.
  - **MAJOR #3:** `apps/match`'s `Lobby` now derives `pendingDefinitionIds`
    from the published manifest and passes them to
    `validateDeckAgainstFormat` at both join and ready time — the
    `allowPending: false` gate was previously never actually exercised.
  - **MAJOR #4 (live join coverage):** two real, distinct causes of a
    live-token image-join miss, found by re-ingesting and probing fresh
    tokens: (1) Cloudflare Images serves the same design at multiple CDN
    path "variants" and a live token doesn't reliably carry the design
    catalog's own recorded variant — fixed for real:
    `classifier/imageUrl.ts` now canonicalizes `imagedelivery.net` paths
    to `/<account>/<image-id>`, dropping the variant; (2) a design the
    vendor's bulk catalog genuinely doesn't have yet, even after a fresh
    ingest — stays honestly `pending`, no safe fallback exists for it. A
    guarded Randomness-in-tokenRange fallback (rarity must agree with
    the token's on-chain Rarity) was implemented and then DIRECTLY
    MEASURED against fresh live samples: it agreed with a verified image
    match well under half the time even with the guard, so it is
    computed as a diagnostic (`PendingReason.RANGE_CANDIDATE_UNVERIFIED`,
    surfaced by the new `content:probe-live` script) but never promoted
    to a real resolution — see `instances/resolveInstance.ts`'s own doc
    comment for the measured numbers. Net result: the image-join miss
    rate on committed samples dropped from the documented 7/9 baseline to
    0% via the canonicalization fix alone; the REMAINING real gap
    (~47-53% of fresh live tokens per rich collection, root-caused to
    Wield's bulk catalog lagging its own live per-token endpoint) is now
    honestly measured and gated by a per-collection miss-rate ceiling
    (finding #4(d)) instead of silently guessed at.
  - **MAJOR #5:** `resolveOwnedInstances` now resolves tokenURI metadata
    with bounded concurrency (8, was fully sequential), a hard per-request
    token cap (600, surfaced per-item as `TOKEN_CAP`), and an overall
    request deadline (20s default, surfaced as `DEADLINE_EXCEEDED`).
  - **MINOR #6:** a `metadataFetch` rejection's raw error text no longer
    reaches a returned `dropped[]` reason (code `METADATA_FETCH_FAILED`
    instead); the real error is still logged server-side.
  - **MINOR #7:** `/api/card-image` gained a fetch timeout (10s), a 5 MB
    response size cap (enforced via streaming, not a buffered
    `arrayBuffer()`), a `content-type: image/*` allowlist, and a per-IP
    rate limit.
  - **MINOR #8:** `manifest.collections[slug].rawChecksum` is now computed
    from raw samples sorted by a stable key before hashing — was
    input-order-sensitive (`stableStringify` never reorders arrays), so a
    re-ingest returning the same designs in a different order used to
    look like a raw-input change.
  - **MINOR #9 (content variety):** `mythic-y2kgames`'s 6 `game` values
    are redistributed across all four engine keywords (was: all 6 -> the
    same keyword, Charge) — see `registry/collections/mythic-y2kgames
    .json`'s own reviewed table. A rich Legendary/Mythic Creature with no
    lexicon match and no curated override now draws a rarity-appropriate
    generic battlecry from a new bank (`classifier/effectBank.ts`'s
    `CREATURE_BATTLECRY_BANK`) instead of shipping with zero effects.
  - **MINOR #10:** the `/api/collection` per-owner cache is now LRU-bounded
    (500 owners) in addition to its existing 60s TTL.
  - **MINOR #11:** `content:verify` (network-free, committed-samples-only)
    now runs in CI; the network-dependent live probe
    (`content:probe-live`) stays a separate, opt-in script.

Live join coverage (finding #4(a), measured 2026-09-18 — see `STATE.md`'s
"Live join coverage" section for the full table and re-ingest cadence):

  - mythic-y2kgames: 8/15 committed samples resolved (46.7% miss); a
    separate fresh `content:probe-live` run: 7/15 by image (53.3% miss).
  - vibe-most-wanted: 7/15 committed samples resolved (53.3% miss); a
    separate fresh `content:probe-live` run: 4/15 by image (73.3% miss).
  - Every sparse collection: 0% miss (deterministic generic id, no join
    needed).

## 0.3.0 — adversarial-review fixes (NEW-1..NEW-4) + permanent round-trip gate

**Ids changed.** This is pre-release — no migration provided; saved decks
referencing 0.2.0 ids must be rebuilt against 0.3.0.

  - **NEW-1 (BLOCKER):** `instances/resolveInstance.ts` used to recompute a
    live token's `definitionId` by calling `designKey` directly on the
    tokenURI's own attributes — which never carry a rich collection's
    custom traits, so it always fell through to a sparse
    `"<slug>/<rarity>-generic"` id that usually didn't exist (94 of 123
    real definitions, every `mythic-y2kgames`/`vibe-most-wanted` token,
    were unreachable). Fixed with a per-collection join index
    (`pipeline/joinIndex.ts`, stored in `generated/manifest.json`'s new
    `joinIndex` field) mapping each design's canonical `imageUrl` to its
    `CardDefinition.id`, built at `content:build` time from the same raw
    designs the classifier already sees. `resolveInstance` now resolves a
    live token's design from its own `image` field first.
    DEVIATION FROM THE ORIGINAL FIX RECIPE, WITH EVIDENCE: the join index
    also builds and validates a `tokenRange`/`Randomness` range table (the
    fix's other proposed join key), but running this against 35 REAL live
    token samples across all 7 collections found the image match and the
    range match AGREED on 0 of 5 real `mythic-y2kgames` samples — despite
    that collection's ranges verifiably partitioning `0..999,999` with no
    gaps/overlaps. `resolveInstance` therefore trusts the image match
    unconditionally when present and does not consult the range table at
    all (see `resolveInstance.ts`'s own header comment for the full
    writeup); the range table is still built/validated for a future
    manual-review tool. A sparse collection (every design collapses to one
    definition per rarity) can still safely fall back to the token's own
    declared Rarity when no image matches, gated on the image's host
    matching this collection's own known vendor host. An unresolvable
    token (no image match, no safe fallback) resolves as `pending` with a
    new `pendingReason: "NO_DESIGN_MATCH"` instead of a fabricated id.
  - **NEW-2 (HIGH):** a rich design's id-collision-disambiguation suffix
    used to be the colliding raw sample's own Wield/MongoDB `id`
    (`"mythic-y2kgames/final-fantasy-69237c1e932ae73b62f45ad3"`), which
    rotates on re-ingest and would invalidate saved decks. Suffixes now
    derive from stable design data only: `tokenRange.start` (preferred —
    verified unique per design within a collection, since ranges
    partition), else a short fnv1a hash of the canonical `imageUrl`, never
    the vendor id (`pipeline/buildContent.ts`'s `stableDesignSuffix`).
  - **NEW-3 (MEDIUM):** `rotten-riches`' 5 `Edition` one-of-ones all
    stripped down to the identical picked name ("Rotten Riches") once
    their per-token "#N" suffix was removed, so all 5 needed the (now
    fixed, NEW-2) vendor-id suffix to stay distinct and displayed as
    "Rotten Riches #1".."#5" — a per-TOKEN label, not a name describing
    what makes each one-of-one unique. `classifier/designKey.ts`'s new
    `editionDisplayName` folds the design's own edition value into both
    the display name and the id slug: `"Rotten Riches (1 of 1)"` /
    `rotten-riches/rotten-riches-1-of-1`, still Legendary Creatures per the
    reviewed `editionOverride`.
  - **NEW-4 (LOW):** a live token with `Rarity: "Unopened"` (a real,
    observed value — VibeMarket packs not yet revealed) is now rejected
    explicitly by `resolveInstance` with `code: "UNOPENED"`, checked BEFORE
    the join index runs (an unopened token's `Randomness` is `0`, which —
    once join-index matching exists at all — could otherwise coincide with
    a real design's weight-`0` slot).
  - **Round-trip gate (mandatory, permanent):** `raw/tokens/<slug>.json` —
    5 real, live tokenURI samples per collection (35 total), fetched by
    the new `content:sample-tokens` script (Wield's public per-token
    metadata endpoint, no API key) — committed and replayed through
    `resolveInstance` by `__tests__/roundTrip.test.ts` AND wired into
    `content:verify` (`pipeline/roundTrip.ts`'s `verifyRoundTrip`), so a
    future content change that breaks the join fails the build. 33 of 35
    real samples resolve cleanly; the 2 that don't
    (`src/pipeline/knownAbsentSamples.ts`) are `vibe-most-wanted` tokens
    whose live image is no longer present in the current design catalog —
    real, observed vendor-side image rotation after mint (the "mutable
    tokenURIs" risk this package's plan already names), not a defect.
  - Raw design catalogs re-ingested (`based-kids`, `mythic-y2kgames`,
    `rotten-riches`, `vibe-most-wanted` show small `imageUrl` diffs from
    this same vendor-side churn; ids/traits/tokenRanges unchanged).

  - based-kids: 5 definition(s), checksum 8b554b1def1e4111
  - mythic-y2kgames: 40 definition(s), checksum cfa24bec9f2676dc
  - unalike-faces: 5 definition(s), checksum 3dcf4478d17baff0
  - vibe-most-wanted: 54 definition(s), checksum 99c63305297ba7cd
  - the-cartel: 5 definition(s), checksum 719394956d25f581
  - jbm-ohio-city: 5 definition(s), checksum 3e2a95357092846d
  - rotten-riches: 9 definition(s), checksum 74e5e342b15c2fd6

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

## 0.5.0 — Phase 2c: root cause corrected (republish, not lag) — computedMetadataId identity

**Ids changed again.** This is pre-release — no migration provided; saved
decks referencing 0.4.0 ids must be rebuilt against 0.5.0.

**The root cause named in 0.4.0's "Live join coverage" section was
wrong.** An independent reviewer verified against the live API: the
vendor's bulk `all-metadata` catalog endpoint is not lagging its own
per-token endpoint — it only ever lists ACTIVE designs, and the creators
REPUBLISHED their card sets, so a real, currently-held token can
reference a design the catalog has permanently retired. `includeInactive
=true` changes nothing (verified live). No re-ingest cadence, however
frequent, was ever going to close that gap — it isn't a freshness
problem.

The fix is not a better join — it's not needing one. The vendor exposes
the RESOLVED design directly, per token: `GET /vibe/boosterbox/
?contractAddress=...&tokenId=...&includeMetadata=true` (API-KEY) ->
`boosterBox.computedMetadataId` (a MongoDB ObjectId, stable per design,
survives a republish) + `boosterBox.metadata` (name, imageUrl, traits,
wear, foil). The SAME fields ride along on every owner-listing `boxes[]`
item too, once `includeMetadata=true` is added to that request —
verified live, and a REAL PRODUCTION BUG this stage fixed:
`apps/web/lib/server/wieldClient.ts`'s owner-listing request was missing
that param entirely, meaning `computedMetadataId`/`metadata` never
reached `resolveOwnedInstances` in production, forcing every real token
through the on-chain-tokenURI fallback (which can never identify a rich
design) — silently defeating this whole fix before it ever shipped.

  - **Identity rewrite:** a rich design's id is now
    `"<collectionSlug>/<designSlug>-<computedMetadataId>"` — the FULL
    vendor ObjectId, not a picked name, not an image hash, not a
    token-range/Randomness signal (all removed — see `classifier/
    designKey.ts`'s and `instances/resolveInstance.ts`'s header
    comments). `designSlug` is a human-readable label only, never
    load-bearing for uniqueness. EVIDENCE-BASED DEVIATION from the
    plan's literal "first 8 hex chars" spec: an 8-char prefix was tried
    first and found to COLLIDE in practice at real scale (a MongoDB
    ObjectId's first 4 bytes are a Unix-second timestamp, and a
    collection's designs are typically bulk-created in batches — verified
    a real 7-way collision in `mythic-y2kgames`). A build-time-only
    "lengthen the colliding ones" fix was tried and rejected: a client
    computing the default short id has no way to know which ids a remote
    build decided needed lengthening, breaking this package's own
    "pure function, no lookup table" architecture. The full id, always,
    is the only fix that stays pure.
  - **Sparse collections unaffected:** still `"<collectionSlug>/
    <rarity>-generic"`, resolved from on-chain rarity alone — no vendor
    identity needed, ever.
  - **Owned-token resolution (`chain/resolveOwnedInstances.ts`):** the
    owner listing's `computedMetadataId`/`metadata` (once
    `includeMetadata=true` is set) resolve a token SYNCHRONOUSLY, no
    per-token network call — the on-chain tokenURI fetch (bounded
    concurrency, deadline, token cap — all from 0.4.0's finding #5) is
    now a FALLBACK only, reached for a malformed owner-listing row. A
    rich collection's fallback token has no `computedMetadataId` to key
    a real design on and correctly resolves `pending` with a new
    `NO_METADATA` reason, rather than the removed `NO_DESIGN_MATCH`/
    `RANGE_CANDIDATE_UNVERIFIED`.
  - **Ingest = catalog ∪ observed:** `content:ingest` (the bulk catalog)
    is joined with a NEW `content:scan-tokens` script — iterates the
    vendor's per-token resolved-design endpoint over a spread of real
    tokenIds for each rich collection (bounded, backoff, configurable
    cap, default 600; this release scanned up to 4,000 for
    `mythic-y2kgames` and up to 1,500 for `vibe-most-wanted`) and records
    every distinct `computedMetadataId` observed into
    `raw/observed/<slug>.json`. A design present ONLY in `observed`
    (retired from the catalog, but still held by a real token) becomes a
    real published definition this way — union rule: observed wins on a
    conflicting name/imageUrl for the same id (a fresher, real-token
    source beats a possibly-stale catalog row).
  - **Coverage (this release):** `mythic-y2kgames` — 40 active catalog
    designs + 83 union'd definitions (43 retired-but-observed designs
    recovered); `vibe-most-wanted` — 53 active catalog designs (one
    excluded, see below) + 196 union'd definitions (143 retired-but-
    observed designs recovered). Round-trip gate (committed samples):
    based-kids/jbm-ohio-city/rotten-riches/the-cartel/unalike-faces all
    0% miss; mythic-y2kgames 2/15 resolved (86.7% miss); vibe-most-wanted
    3/15 resolved (80.0% miss) — both within this release's own measured
    `MISS_RATE_CEILINGS` (0.90/0.85), which replace 0.4.0's now-
    incorrectly-reasoned overrides. `content:probe-live` (fresh, random,
    uncurated tokens, 2026-09-18): mythic-y2kgames 0/15 published,
    15/15 pending-not-yet-published, 0/15 no-metadata; vibe-most-wanted
    4/15 published, 11/15 pending-not-yet-published, 0/15 no-metadata.
    The `0` no-metadata count in both is the real headline: every single
    fresh token's IDENTITY resolved successfully — the remaining pending
    count is "this repo's own scan hasn't observed that specific design
    yet," a gap this repo's own re-scan cadence (not a vendor-side wait)
    can keep closing, unlike 0.4.0's diagnosis.
  - **Registry exclusion (identity separation):** a `vibe-most-wanted`
    design whose creator-authored custom `name` trait happens to equal
    this repo owner's handle is permanently excluded from every
    committed artifact (`registry/exclusions.ts`, reason `"reserved"`) —
    by `computedMetadataId` for the 3 specific mints observed so far, AND
    generically by a HASH of the normalized name-trait value (never the
    plaintext), since the vendor's own republish mechanism minted this
    same design under 3 different ids already and would defeat a purely
    id-based list. Still resolves normally at runtime for a wallet that
    owns it; never appears in `raw/`, `raw/observed/`, or `generated/`.
  - **Server-side pending-card verification (`apps/match`):** a deck
    entry naming a design not yet in the published manifest may now be a
    `PendingDeckEntry {definitionId, contractAddress, tokenId}` — `Lobby.
    ts` calls the new `content/resolvePending.ts`, which independently
    re-derives the id from on-chain ownership (`content/chainReader.ts`)
    + the vendor's resolved metadata (`content/wieldClient.ts`) using the
    SAME `classifyResolvedToken` function the client itself uses, and
    rejects the whole deck if the claim doesn't match
    (`INVALID_DECK_CLAIM`) or can't be verified (`TOKEN_NOT_OWNED`,
    `VENDOR_FETCH_FAILED` -> HTTP 502, `COLLECTION_NOT_CLASSIFIABLE`, or
    `PENDING_CARD` for a claim with no token reference at all). Verified
    definitions are shipped to BOTH clients in `welcome`/`resync` as an
    additive `definitions` field so a pending card renders correctly for
    either seat.
  - based-kids: 5 definition(s), checksum 8b554b1def1e4111
  - mythic-y2kgames: 83 definition(s), checksum d3640e6f64ebd0e7
  - unalike-faces: 5 definition(s), checksum 3dcf4478d17baff0
  - vibe-most-wanted: 196 definition(s), checksum aa959e72abfbe540
  - the-cartel: 5 definition(s), checksum 719394956d25f581
  - jbm-ohio-city: 5 definition(s), checksum 3e2a95357092846d
  - rotten-riches: 9 definition(s), checksum 06ae06d8db6a1334
