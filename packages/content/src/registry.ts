import type { CardDefinition, ContentRegistry } from "@gom/engine";

/**
 * Builds the `ContentRegistry` `EngineContext.content` expects, from a
 * flat definition list. Pure, no I/O — same pattern
 * `packages/ai/sim/aiVsAi.ts`'s private `buildRegistry` already uses, made
 * a real exported function here since `packages/content` is the layer
 * that's actually supposed to own it.
 */
export function createRegistry(definitions: CardDefinition[]): ContentRegistry {
  const byId = new Map(definitions.map((d) => [d.id, d]));
  return {
    get: (definitionId: string) => byId.get(definitionId),
    has: (definitionId: string) => byId.has(definitionId),
  };
}
