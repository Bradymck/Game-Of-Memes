import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearBuiltDeck, getBuiltDeck, setBuiltDeck } from "../deckStore";

const STORAGE_KEY = "gom:builtDeck";

/** `deckStore`'s "loaded from sessionStorage" cache is a module-level
 * singleton, so verifying an actual sessionStorage round-trip (as opposed
 * to the in-memory value `setBuiltDeck` already set) needs a genuinely
 * fresh module instance — `vi.resetModules()` + a fresh dynamic import. */
async function freshDeckStore() {
  vi.resetModules();
  return import("../deckStore");
}

beforeEach(() => {
  clearBuiltDeck();
  window.sessionStorage.clear();
});

afterEach(() => {
  clearBuiltDeck();
  window.sessionStorage.clear();
});

describe("deckStore", () => {
  it("returns null when nothing has been stored", () => {
    expect(getBuiltDeck()).toBeNull();
  });

  it("returns what was just set", () => {
    setBuiltDeck({ definitionIds: ["a", "b", "c"] });
    expect(getBuiltDeck()).toEqual({ definitionIds: ["a", "b", "c"] });
  });

  it("persists only the ids to sessionStorage", () => {
    setBuiltDeck({ definitionIds: ["legacy/0xabc-1", "starter/common-pup"] });
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toEqual({
      definitionIds: ["legacy/0xabc-1", "starter/common-pup"],
    });
  });

  it("clearBuiltDeck removes both the in-memory and persisted copy", () => {
    setBuiltDeck({ definitionIds: ["a"] });
    clearBuiltDeck();
    expect(getBuiltDeck()).toBeNull();
    expect(window.sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("a fresh module load reads a previously persisted deck back from sessionStorage", async () => {
    setBuiltDeck({ definitionIds: ["x", "y"] });

    const fresh = await freshDeckStore();
    expect(fresh.getBuiltDeck()).toEqual({ definitionIds: ["x", "y"] });
  });

  it("ignores malformed sessionStorage content instead of throwing", async () => {
    window.sessionStorage.setItem(STORAGE_KEY, "not json");

    const fresh = await freshDeckStore();
    expect(fresh.getBuiltDeck()).toBeNull();
  });

  it("ignores a stored value whose definitionIds is not an array", async () => {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ definitionIds: "nope" }),
    );

    const fresh = await freshDeckStore();
    expect(fresh.getBuiltDeck()).toBeNull();
  });
});
