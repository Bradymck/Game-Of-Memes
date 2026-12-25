import { createRegistry, STARTER_SET } from "@gom/content";
import type { CardDefinition, ContentRegistry } from "@gom/engine";

/**
 * The content this stage of the match server plays with: the free starter
 * set (`packages/content`'s `STARTER_SET`), exactly what stage 3's
 * single-player client already uses. Phase 2 (moved-down in the plan)
 * replaces this with the real ingest/classify/publish pipeline, keyed by a
 * `contentVersion` resolved from `env` (a Supabase-backed snapshot id).
 *
 * Every caller in this package goes through `getContentSource(env)` —
 * never imports `STARTER_SET` directly — so that swap is a one-function
 * change here, not a grep-and-replace across `Lobby`/`MatchRoom`. `env` is
 * unused today (the starter set doesn't vary per environment) but is
 * threaded through now so the injection point already exists.
 */
export interface ContentSource {
  definitions: CardDefinition[];
  contentVersion: string;
}

export function getContentSource(_env: unknown): ContentSource {
  return { definitions: STARTER_SET, contentVersion: "starter-0.0.0" };
}

export function buildContentRegistry(source: ContentSource): ContentRegistry {
  return createRegistry(source.definitions);
}
