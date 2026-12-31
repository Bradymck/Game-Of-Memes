import type { CardDefinition, ContentRegistry } from "@gom/engine";
import basedKidsRaw from "../generated/based-kids.json";
import jbmOhioCityRaw from "../generated/jbm-ohio-city.json";
import mythicY2kgamesRaw from "../generated/mythic-y2kgames.json";
import rottenRichesRaw from "../generated/rotten-riches.json";
import theCartelRaw from "../generated/the-cartel.json";
import unalikeFacesRaw from "../generated/unalike-faces.json";
import vibeMostWantedRaw from "../generated/vibe-most-wanted.json";
import manifestRaw from "../generated/manifest.json";
import { parseCardDefinition } from "./schema";
import { parseContentManifest, type ContentManifest } from "./manifest";
// Explicit "./registry" (the file), not "./registry/index" (the
// collection-registry directory) — see registry/index.ts's own header
// comment on why a file wins over a same-named sibling directory in
// every resolver this monorepo uses, and why every caller that wants the
// engine `ContentRegistry` builder (as opposed to the collection
// registry) must spell the path out this way rather than relying on that
// precedence silently continuing to hold.
import { createRegistry } from "./registry";
import { STARTER_SET } from "./starter";

/**
 * Every generated collection's raw JSON, imported statically so this
 * module works unmodified in every runtime this monorepo bundles for:
 * Node (`apps/web`, `vitest`), the Cloudflare Workers runtime (`apps/
 * match`, via wrangler/esbuild's JSON loader), and `tsx` (scripts). No
 * `fs`/network read anywhere in this file — `fs` doesn't exist in
 * Workers, and re-reading a raw wallet ingest here would defeat the
 * entire point of a pinned, versioned content snapshot.
 *
 * Hardcoded by name (not a directory scan) for the same reason `registry/
 * index.ts` hardcodes its own 7 collection-registry JSON imports: a
 * directory listing isn't a thing a static import graph can express, and
 * a new collection's generated file needs a reviewed, intentional import
 * added here anyway (the classifier/registry side of onboarding a new
 * collection already requires the same kind of explicit, reviewed
 * change).
 */
const GENERATED_COLLECTIONS: readonly unknown[][] = [
  basedKidsRaw,
  jbmOhioCityRaw,
  mythicY2kgamesRaw,
  rottenRichesRaw,
  theCartelRaw,
  unalikeFacesRaw,
  vibeMostWantedRaw,
];

/**
 * Finding 5 (Phase 6 review): a replay is only genuinely reproducible
 * "from the database alone" if the database records enough to rebuild the
 * EXACT `ContentRegistry` a match was played against — a version string +
 * checksum (what `gom_content_versions` stored before this fix) proves
 * nothing changed, but can't rebuild the registry itself. This is the
 * shape `content:register-version` now writes into that table's
 * `manifest` jsonb column: the full manifest metadata plus every raw
 * `CardDefinition` (`definitions` — pre-validation, exactly what
 * `parseCardDefinition` expects) needed to reconstruct
 * `loadPublishedContent()`'s own `definitions`/`registry` independent of
 * whatever content this repo currently has deployed.
 */
export interface StoredContentSnapshot {
  manifest: ContentManifest;
  /** Raw (unvalidated) card definitions, re-validated by
   * `contentFromStoredSnapshot` via `parseCardDefinition` — the same
   * "never trust already-stored JSON as already-correct" posture
   * `loadPublishedContent()` itself takes for the generated files. */
  definitions: unknown[];
}

/** Finding 5: rebuilds a `ContentRegistry` (+ validated definitions) from
 * a `StoredContentSnapshot` — e.g. one read back out of
 * `gom_content_versions.manifest` by `content_version`, entirely
 * independent of whatever `generated/*.json` this repo currently ships.
 * This is what makes a match's replay a genuine database-only guarantee:
 * `createMatch` + folding `gom_match_commands` needs an `EngineContext`
 * whose registry matches the content the match was ACTUALLY played
 * against, not merely "whatever is deployed today". */
export function contentFromStoredSnapshot(stored: StoredContentSnapshot): {
  definitions: CardDefinition[];
  registry: ContentRegistry;
  contentVersion: string;
} {
  const definitions = stored.definitions.map((raw) => parseCardDefinition(raw));
  return {
    definitions,
    registry: createRegistry(definitions),
    contentVersion: stored.manifest.contentVersion,
  };
}

export interface PublishedContent {
  /** The published snapshot's own manifest — `designs`/`joinIndex`/
   * `collections` metadata, per `manifest.ts`. */
  manifest: ContentManifest;
  /** Every generated collection definition PLUS the free starter set
   * (`STARTER_SET`) — the full playable card pool this content version
   * publishes. This is deliberately the ONE list both `apps/web` (deck
   * builder, `/api/collection`) and `apps/match` (lobby/match-room
   * registry) build their `ContentRegistry` from, per the plan's "one
   * read path" rule. */
  definitions: CardDefinition[];
  registry: ContentRegistry;
  contentVersion: string;
}

let cached: PublishedContent | undefined;

/**
 * Loads the committed `generated/*.json` content snapshot — the single
 * function `apps/web` and `apps/match` both call instead of either
 * re-reading the generated files itself or re-declaring its own
 * STARTER_SET-only fallback (`apps/match/src/content/registry.ts`
 * pre-stage-2b). Every definition is re-validated through
 * `parseCardDefinition` at load time (not just trusted as already-correct
 * JSON), same "fail loudly on a malformed shape" posture `registry/
 * index.ts` already takes for the collection registry's own files.
 *
 * Memoized: the generated JSON this module statically imports never
 * changes at runtime (a new `contentVersion` is a new commit + redeploy,
 * never a live reload), so repeat callers — every match-server request
 * that isn't already served from `MatchRoom`'s own `engineContextCache`
 * — get the same parsed objects and the same `ContentRegistry` instance
 * back instead of re-validating and rebuilding on every call.
 */
export function loadPublishedContent(): PublishedContent {
  if (cached) return cached;

  const generatedDefinitions = GENERATED_COLLECTIONS.flatMap((collection) =>
    collection.map((raw) => parseCardDefinition(raw)),
  );
  const definitions = [...generatedDefinitions, ...STARTER_SET];
  const manifest = parseContentManifest(manifestRaw);

  cached = {
    manifest,
    definitions,
    registry: createRegistry(definitions),
    contentVersion: manifest.contentVersion,
  };
  return cached;
}
