import {
  createRegistry,
  loadPublishedContent,
  manifestToPublishedDesignLookup,
  type PublishedDesignLookup,
} from "@gom/content";
import type { CardDefinition, ContentRegistry } from "@gom/engine";

/**
 * Stage 2b: the content this match server plays with is now the published
 * content snapshot (`packages/content`'s `loadPublishedContent()`) —
 * every generated collection definition plus the free starter set — not
 * the starter-set-only placeholder this file used before. `contentVersion`
 * comes straight from the snapshot's own manifest, no longer a hardcoded
 * `"starter-0.0.0"` literal.
 *
 * Every caller in this package still goes through `getContentSource(env)`
 * — never imports `loadPublishedContent`/`STARTER_SET` directly — so a
 * future per-environment content version (a real Supabase-backed snapshot
 * id, per the original plan) is a one-function change here, not a
 * grep-and-replace across `Lobby`/`MatchRoom`. `env` is unused today (the
 * published snapshot doesn't vary per environment yet) but is threaded
 * through now so the injection point already exists.
 */
export interface ContentSource {
  definitions: CardDefinition[];
  contentVersion: string;
  /** Finding #3: the published manifest's own design lookup — the
   * AUTHORITY `Lobby.ts` derives its `pendingDefinitionIds` set from
   * (every id in a submitted deck that ISN'T in this manifest, and isn't
   * a starter id, is pending). Deliberately the manifest, not
   * `definitions`/the registry: the registry additionally contains the
   * free starter set, which is never "pending" despite never appearing
   * in `manifest.designs` either (it's synthetic, not classified from
   * raw token data). */
  manifest: PublishedDesignLookup;
}

export function getContentSource(_env: unknown): ContentSource {
  const content = loadPublishedContent();
  return {
    definitions: content.definitions,
    contentVersion: content.contentVersion,
    manifest: manifestToPublishedDesignLookup(content.manifest),
  };
}

/**
 * Phase 2c: `extraDefinitions` merges in a match's server-DERIVED pending
 * card definitions (`resolvePending.ts`, stored in `MatchMeta.
 * derivedDefinitions`) — the published snapshot alone never contains
 * these (they aren't published), but `createMatch`/`applyCommand`/
 * `buildView` all need a `ContentRegistry` that can resolve them, or a
 * verified pending card would fail with `UNKNOWN_CARD_DEFINITION` the
 * moment it's actually played. Omitted/empty for the common case (no
 * pending cards in this match) — identical to the pre-Phase-2c registry.
 */
export function buildContentRegistry(
  source: ContentSource,
  extraDefinitions: readonly CardDefinition[] = [],
): ContentRegistry {
  return createRegistry([...source.definitions, ...extraDefinitions]);
}
