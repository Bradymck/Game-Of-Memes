/**
 * A small module-level store for the deck builder's (`app/deck/page.tsx`)
 * selection, so the pre-match screen (`app/page.tsx`) can offer "Play with
 * my built deck" as a third option when one exists.
 *
 * Only definition ids are persisted (to `sessionStorage`, per the plan) —
 * NOT a `ContentRegistry`, which isn't serializable. The reading side
 * rebuilds the identical registry the deck builder used (today: the
 * wallet's own `useVibeMarketCards` collection, adapted via
 * `adaptLegacyCards`, merged with `STARTER_SET` — see `decks.ts`/
 * `app/deck/page.tsx`) and re-validates the stored ids against it, rather
 * than trusting a serialized registry blindly.
 */

const STORAGE_KEY = "gom:builtDeck";

export interface BuiltDeck {
  definitionIds: string[];
}

let current: BuiltDeck | null = null;
let loadedFromStorage = false;

function readFromSessionStorage(): BuiltDeck | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !Array.isArray((parsed as { definitionIds?: unknown }).definitionIds)
    ) {
      return null;
    }
    const definitionIds = (
      parsed as { definitionIds: unknown[] }
    ).definitionIds.filter((id): id is string => typeof id === "string");
    return { definitionIds };
  } catch {
    return null;
  }
}

/** Returns the currently stored built deck, if any — reading from
 * `sessionStorage` once per page load (in-memory afterward, so repeated
 * calls this session are cheap and consistent). */
export function getBuiltDeck(): BuiltDeck | null {
  if (!loadedFromStorage) {
    current = readFromSessionStorage();
    loadedFromStorage = true;
  }
  return current;
}

export function setBuiltDeck(deck: BuiltDeck): void {
  current = deck;
  loadedFromStorage = true;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(deck));
  } catch {
    // sessionStorage may be unavailable (private browsing, quota) — the
    // in-memory copy above still serves the rest of this page session.
  }
}

export function clearBuiltDeck(): void {
  current = null;
  loadedFromStorage = true;
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
