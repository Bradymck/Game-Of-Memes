/**
 * The one shared placeholder card image every synthetic/generated
 * definition without real pinned art falls back to — an existing generic
 * asset (`apps/web/public/placeholder.svg`). Centralized here so
 * `starter.ts`, `registry/tokens.ts`, and `classifier/classify.ts` can't
 * drift from each other on the exact string.
 */
export const PLACEHOLDER_CARD_IMAGE = "/placeholder.svg";
