import { describe, expect, it } from "vitest";
import { createRegistry } from "../src/registry";
import { STARTER_SET } from "../src/starter";
import {
  UNRESTRICTED_FORMAT,
  isStarterDefinitionId,
  validateDeckAgainstFormat,
  fillWithStarterCards,
} from "../src/deck/format";
import { isGenericDefinitionId } from "../src/validateDeck";

const registry = createRegistry(STARTER_SET);

describe("isStarterDefinitionId", () => {
  it("matches every real STARTER_SET id", () => {
    for (const def of STARTER_SET) {
      expect(isStarterDefinitionId(def.id)).toBe(true);
    }
  });

  it("does not match a collection-namespaced or legacy id", () => {
    expect(isStarterDefinitionId("based-kids/common-generic")).toBe(false);
    expect(isStarterDefinitionId("legacy/0xabc-1")).toBe(false);
    expect(isStarterDefinitionId("synthetic/token-1-1")).toBe(false);
  });

  it("BLOCKER regression (finding #2): a real mythic-y2kgames id is NOT treated as a starter card, even though it starts with a rarity word", () => {
    // The old regex (`/^(common|rare|epic|legendary|mythic)-/`) matched
    // ANY id whose first path segment starts with one of these words —
    // including a real generated collection SLUG that happens to, like
    // this one. Every one of `mythic-y2kgames`'s 40 real ids has this
    // exact shape.
    expect(isStarterDefinitionId("mythic-y2kgames/final-fantasy")).toBe(false);
    expect(isStarterDefinitionId("mythic-y2kgames/final-fantasy-174700")).toBe(
      false,
    );
  });

  it("still matches a real starter id that happens to share a rarity-word prefix with the y2k collection slug", () => {
    // Confirms the fix isn't simply "exclude anything with a slash" — a
    // literal STARTER_SET id starting with "mythic-" must still match.
    expect(isStarterDefinitionId("mythic-worldstone")).toBe(true);
  });
});

describe("isGenericDefinitionId — stage 2a collapsed-sparse-design ids", () => {
  it("treats a classifier collapsed-sparse id as generic (uncapped)", () => {
    expect(isGenericDefinitionId("based-kids/common-generic")).toBe(true);
    expect(isGenericDefinitionId("jbm-ohio-city/legendary-generic")).toBe(true);
  });

  it("does NOT treat a rich (non-collapsed) design id as generic", () => {
    expect(isGenericDefinitionId("jbm-ohio-city/ricky-a1b2c3d4")).toBe(false);
  });

  it("still treats legacy/-prefixed ids as generic (unchanged behavior)", () => {
    expect(isGenericDefinitionId("legacy/0xabc-1")).toBe(true);
  });
});

describe("validateDeckAgainstFormat", () => {
  function legalFiller(size: number): string[] {
    const filler: string[] = [];
    for (const def of STARTER_SET) {
      const cap = def.rarity === "Legendary" || def.rarity === "Mythic" ? 1 : 2;
      for (let i = 0; i < cap && filler.length < size; i++) filler.push(def.id);
      if (filler.length >= size) break;
    }
    return filler;
  }

  it("passes a structurally legal deck under the unrestricted format", () => {
    const deck = legalFiller(30);
    expect(
      validateDeckAgainstFormat(deck, registry, UNRESTRICTED_FORMAT),
    ).toEqual({ ok: true });
  });

  it("rejects a deck containing a banned card with a dedicated BANNED_CARD code (finding #11)", () => {
    const deck = legalFiller(30);
    const format = { ...UNRESTRICTED_FORMAT, bannedDefinitionIds: [deck[0]!] };
    const result = validateDeckAgainstFormat(deck, registry, format);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.code === "BANNED_CARD")).toBe(true);
      // REWRITTEN (finding #11): this used to be reported as
      // `TOO_MANY_COPIES` — the wrong code for a ban, which has nothing
      // to do with copy counts.
      expect(result.errors.some((e) => e.code === "TOO_MANY_COPIES")).toBe(
        false,
      );
    }
  });

  it('a "standard" policy format rejects starter cards with a dedicated STARTER_RESTRICTED code (finding #11)', () => {
    const deck = legalFiller(30);
    const format = { name: "standard", policy: "standard" as const };
    const result = validateDeckAgainstFormat(deck, registry, format);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.code === "STARTER_RESTRICTED")).toBe(
        true,
      );
      expect(result.errors.some((e) => e.code === "TOO_MANY_COPIES")).toBe(
        false,
      );
    }
  });

  describe("pending-card enforcement (finding #5)", () => {
    it("UNRESTRICTED_FORMAT (solo practice) allows a pending card", () => {
      const deck = legalFiller(30);
      const result = validateDeckAgainstFormat(
        deck,
        registry,
        UNRESTRICTED_FORMAT,
        undefined,
        { pendingDefinitionIds: new Set([deck[0]!]) },
      );
      expect(result.ok).toBe(true);
    });

    it("a format without allowPending rejects a pending card with PENDING_CARD", () => {
      const deck = legalFiller(30);
      const onlineFormat = {
        name: "online",
        policy: "unrestricted" as const,
        // allowPending omitted -> defaults to rejecting pending cards.
      };
      const result = validateDeckAgainstFormat(
        deck,
        registry,
        onlineFormat,
        undefined,
        { pendingDefinitionIds: new Set([deck[0]!]) },
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.some((e) => e.code === "PENDING_CARD")).toBe(true);
      }
    });

    it("a format with allowPending: true accepts a pending card", () => {
      const deck = legalFiller(30);
      const format = {
        name: "beta-online",
        policy: "unrestricted" as const,
        allowPending: true,
      };
      const result = validateDeckAgainstFormat(
        deck,
        registry,
        format,
        undefined,
        { pendingDefinitionIds: new Set([deck[0]!]) },
      );
      expect(result.ok).toBe(true);
    });

    it("omitting pendingDefinitionIds entirely never rejects anything as pending", () => {
      const deck = legalFiller(30);
      const onlineFormat = { name: "online", policy: "unrestricted" as const };
      const result = validateDeckAgainstFormat(deck, registry, onlineFormat);
      expect(result.ok).toBe(true);
    });
  });
});

describe("fillWithStarterCards", () => {
  it("fills the remaining slots deterministically, respecting copy caps", () => {
    const deck = fillWithStarterCards([], 30, STARTER_SET);
    expect(deck).toHaveLength(30);
    expect(validateDeckAgainstFormat(deck, registry)).toEqual({ ok: true });
  });

  it("keeps already-owned cards and only fills the gap", () => {
    const owned = ["common-pup", "common-pup"];
    const deck = fillWithStarterCards(owned, 10, STARTER_SET);
    expect(deck.slice(0, 2)).toEqual(owned);
    expect(deck).toHaveLength(10);
  });

  it("truncates rather than pads when already at/over target size", () => {
    const owned = Array.from({ length: 35 }, () => "common-pup");
    const deck = fillWithStarterCards(owned, 30, STARTER_SET);
    expect(deck).toHaveLength(30);
  });

  it("running it twice on the same input produces the same deck (deterministic, no RNG)", () => {
    const a = fillWithStarterCards(["common-pup"], 30, STARTER_SET);
    const b = fillWithStarterCards(["common-pup"], 30, STARTER_SET);
    expect(a).toEqual(b);
  });
});
