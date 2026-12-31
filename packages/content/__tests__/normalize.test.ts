import { describe, expect, it } from "vitest";
import {
  normalizeAttributes,
  sanitizeTraitString,
} from "../src/classifier/normalize";

describe("sanitizeTraitString", () => {
  it("strips control characters", () => {
    expect(sanitizeTraitString("hello\x00\x1Fworld\x7F")).toBe("helloworld");
  });

  it("strips HTML tags", () => {
    expect(sanitizeTraitString("<script>alert(1)</script>arson")).toBe(
      "alert(1)arson",
    );
  });

  it("trims whitespace", () => {
    expect(sanitizeTraitString("  padded  ")).toBe("padded");
  });

  it("clamps to 100 characters", () => {
    const long = "a".repeat(500);
    expect(sanitizeTraitString(long)).toHaveLength(100);
  });

  it("coerces non-string values to strings", () => {
    expect(sanitizeTraitString(42)).toBe("42");
    expect(sanitizeTraitString(null)).toBe("");
    expect(sanitizeTraitString(undefined)).toBe("");
  });
});

describe("normalizeAttributes", () => {
  it("splits standard six traits from custom traits", () => {
    const result = normalizeAttributes([
      { trait_type: "Rarity", value: "Epic" },
      { trait_type: "Randomness", value: 123 },
      { trait_type: "Status", value: "Revealed" },
      { trait_type: "Wear", value: "Mint" },
      { trait_type: "Wear Value", value: 0.1 },
      { trait_type: "Foil", value: "Prize" },
      { trait_type: "Game", value: "Sonic" },
      { trait_type: "Crime", value: "Arson" },
    ]);

    expect(result.rarity).toBe("Epic");
    expect(result.wear).toBe("Mint");
    expect(result.wearValue).toBe(0.1);
    expect(result.foil).toBe("Prize");
    expect(result.status).toBe("Revealed");
    expect(result.custom).toEqual({ game: "sonic", crime: "arson" });
  });

  it("lowercases and trims custom trait keys and values", () => {
    const result = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "  Game  ", value: "  Mega Man  " },
    ]);
    expect(result.custom).toEqual({ game: "mega man" });
  });

  it("handles a missing/unrecognized rarity by leaving it undefined", () => {
    const result = normalizeAttributes([
      { trait_type: "Rarity", value: "Unopened" },
    ]);
    expect(result.rarity).toBeUndefined();
  });

  it("returns an empty result for null/undefined/non-array input", () => {
    expect(normalizeAttributes(undefined)).toEqual({ custom: {} });
    expect(normalizeAttributes(null)).toEqual({ custom: {} });
    expect(normalizeAttributes("not an array" as unknown as undefined)).toEqual(
      {
        custom: {},
      },
    );
  });

  it("skips malformed attribute entries instead of throwing", () => {
    const result = normalizeAttributes([
      null,
      42,
      { trait_type: 123, value: "bad key type" },
      { value: "no trait_type" },
      { trait_type: "Rarity", value: "Rare" },
    ] as unknown[]);
    expect(result.rarity).toBe("Rare");
    expect(result.custom).toEqual({});
  });

  it("hostile trait strings (control chars, HTML, script injection attempts) never reach a raw value unsanitized", () => {
    const result = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      {
        trait_type: "crime",
        value: "<script>window.location='evil'</script>arson\x00",
      },
    ]);
    // The sanitizer strips TAG DELIMITERS (never full script content — it
    // is not a full HTML/script sanitizer, only a "never let this reach a
    // keyword/effect kind directly" guard), so the surviving text is
    // whatever was between/around the tags, lowercased, with no angle
    // brackets or control characters left in it anywhere — exactly the
    // property that matters here: this opaque string can only ever be
    // used as a lexicon lookup KEY (see `lexicon.test.ts`'s own
    // injection-attempt coverage for the end-to-end "matches nothing"
    // proof), never interpolated or executed.
    expect(result.custom.crime).toBe("window.location='evil'arson");
    expect(result.custom.crime).not.toMatch(/[<>]/);
    expect(result.custom.crime).not.toMatch(/[\x00-\x1F\x7F]/);
  });

  it("drops a custom trait whose value sanitizes to empty", () => {
    const result = normalizeAttributes([
      { trait_type: "Rarity", value: "Common" },
      { trait_type: "empty-after-strip", value: "<>" },
    ]);
    expect(result.custom).toEqual({});
  });
});
