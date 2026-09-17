import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { canonicalStringify, fnv1a64, hashState } from "../src/serialize";

describe("canonicalStringify", () => {
  it("is insensitive to object key insertion order", () => {
    const a = { z: 1, a: 2, m: { y: 1, b: 2 } };
    const b = { a: 2, m: { b: 2, y: 1 }, z: 1 };
    expect(canonicalStringify(a)).toBe(canonicalStringify(b));
  });

  it("preserves array element order (never sorts arrays)", () => {
    const a = { list: [3, 1, 2] };
    const b = { list: [1, 2, 3] };
    expect(canonicalStringify(a)).not.toBe(canonicalStringify(b));
  });

  it("distinguishes null from undefined-shaped absence consistently", () => {
    expect(canonicalStringify(null)).toBe("null");
    expect(canonicalStringify(undefined)).toBe("null");
  });

  it("escapes strings safely (no injection via unescaped quotes)", () => {
    const value = { a: 'he said "hi"' };
    const out = canonicalStringify(value);
    expect(() => JSON.parse(out)).not.toThrow();
  });

  it("throws on non-finite numbers rather than silently emitting NaN/Infinity", () => {
    expect(() => canonicalStringify({ a: NaN })).toThrow();
    expect(() => canonicalStringify({ a: Infinity })).toThrow();
  });

  it("round-trips through JSON.parse for plain data", () => {
    const value = {
      matchId: "m1",
      players: [
        { id: "p1", hand: [1, 2, 3] },
        { id: "p2", hand: [] },
      ],
      winnerId: null,
      turnNumber: 4,
      ok: true,
    };
    const canonical = canonicalStringify(value);
    expect(JSON.parse(canonical)).toEqual(value);
  });
});

describe("fnv1a64 / hashState", () => {
  it("is deterministic for the same input", () => {
    expect(fnv1a64("hello")).toBe(fnv1a64("hello"));
    expect(hashState({ a: 1 })).toBe(hashState({ a: 1 }));
  });

  it("hashState is insensitive to key order (goes through canonicalStringify)", () => {
    expect(hashState({ a: 1, b: 2 })).toBe(hashState({ b: 2, a: 1 }));
  });

  it("produces a fixed-width 16-hex-digit string", () => {
    const hash = hashState({ anything: "goes", n: 42 });
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("different content (almost always) produces a different hash", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 50 }),
        fc.string({ minLength: 1, maxLength: 50 }),
        (a, b) => {
          fc.pre(a !== b);
          expect(fnv1a64(a) === fnv1a64(b)).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("handles multi-byte-range UTF-16 code units without truncation collisions", () => {
    // A code unit above 0xFF (e.g. "é" = U+00E9, "字" = U+5B57) must
    // contribute its high byte too — regression guard for a naive
    // `charCodeAt & 0xff`-only fold.
    expect(fnv1a64("café")).not.toBe(fnv1a64("cafe"));
    expect(fnv1a64("字")).not.toBe(fnv1a64(String.fromCharCode(0x5b57 & 0xff)));
  });
});
