import { createRegistry, loadPublishedContent } from "@gom/content";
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
}

export function getContentSource(_env: unknown): ContentSource {
  const content = loadPublishedContent();
  return {
    definitions: content.definitions,
    contentVersion: content.contentVersion,
  };
}

export function buildContentRegistry(source: ContentSource): ContentRegistry {
  return createRegistry(source.definitions);
}
