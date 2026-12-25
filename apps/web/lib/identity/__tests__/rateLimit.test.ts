import { beforeEach, describe, expect, it } from "vitest";
import {
  CAPACITY,
  MAX_TRACKED_KEYS,
  checkRateLimit,
  resetRateLimitStateForTests,
} from "../rateLimit";

describe("checkRateLimit", () => {
  beforeEach(() => {
    resetRateLimitStateForTests();
  });

  it("allows up to CAPACITY requests then rejects the next one", () => {
    for (let i = 0; i < CAPACITY; i++) {
      expect(checkRateLimit("key-a", 0)).toBe(true);
    }
    expect(checkRateLimit("key-a", 0)).toBe(false);
  });

  it("tracks separate keys independently", () => {
    for (let i = 0; i < CAPACITY; i++) checkRateLimit("key-a", 0);
    expect(checkRateLimit("key-a", 0)).toBe(false);
    expect(checkRateLimit("key-b", 0)).toBe(true);
  });

  // Finding 5: eviction at capacity must remove only the single oldest
  // (least-recently-used) entry, never reset every tracked caller's
  // budget back to full at once — the old "clear everything" behavior let
  // an attacker force a free rate-limit reset for EVERY caller just by
  // cycling through enough distinct keys.
  it("evicting at MAX_TRACKED_KEYS only removes the least-recently-used entry, not every tracked key", () => {
    // Exhaust a key FIRST (before anything else exists), then fill the
    // map to exactly capacity with other distinct keys.
    for (let i = 0; i < CAPACITY; i++) checkRateLimit("oldest-key", 0);
    expect(checkRateLimit("oldest-key", 0)).toBe(false); // exhausted, still tracked

    for (let i = 0; i < MAX_TRACKED_KEYS - 1; i++) {
      checkRateLimit(`filler-${i}`, 0);
    }
    // The map is now at exactly MAX_TRACKED_KEYS ("oldest-key" + fillers).
    // One more BRAND NEW key forces exactly one eviction.
    expect(checkRateLimit("newest-key", 0)).toBe(true);

    // A "clear everything" bug would have reset EVERY filler key back to
    // full capacity — assert a filler touched only once still has 9 of
    // its 10 tokens left (not silently refilled to a fresh CAPACITY).
    for (let i = 0; i < CAPACITY - 1; i++) {
      expect(checkRateLimit("filler-0", 0)).toBe(true);
    }
    expect(checkRateLimit("filler-0", 0)).toBe(false);
  });

  it("refills over time up to CAPACITY", () => {
    for (let i = 0; i < CAPACITY; i++) checkRateLimit("key-a", 0);
    expect(checkRateLimit("key-a", 0)).toBe(false);

    // Half the refill window elapses — roughly half capacity refilled.
    expect(checkRateLimit("key-a", 30_000)).toBe(true);
  });
});
