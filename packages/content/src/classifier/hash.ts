/**
 * Pure, deterministic hashing for the classifier's every "hash-picked"
 * decision (sparse Spell-vs-Artifact roll, keyword pool pick, generic
 * effect bank variant pick, design-key fingerprint). FNV-1a 32-bit:
 * simple, fast, stable across platforms/runs, and — critically for the
 * "running the build twice yields byte-identical output" rule — has NO
 * dependency on iteration order, `Date.now`, or `Math.random`.
 *
 * Not cryptographic. Nothing here needs to resist an adversary picking a
 * trait string to land a specific roll — trait values are already
 * clamped/sanitized closed-dictionary lookups by the time they reach a
 * hash (see `normalize.ts`), and a hash roll only decides cosmetic-ish
 * balance variance (which of 2-3 similar effect templates a card gets),
 * never a security boundary.
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // >>> 0 forces the result into the unsigned 32-bit range.
  return hash >>> 0;
}

/** 8-character lowercase hex, zero-padded — the stable short form used by
 * `designKey.ts`'s rich-collection fingerprint and `manifest`/checksum
 * output. */
export function toHex32(value: number): string {
  return (value >>> 0).toString(16).padStart(8, "0");
}

/** A second, independent-enough 32-bit hash (FNV-1a over the reversed
 * string) — combined with `fnv1a32` by `stableChecksum` below to widen the
 * effective hash space for content-checksum purposes (change detection
 * across a whole collection's generated output) without pulling in a real
 * cryptographic hash implementation (`node:crypto`), which would force
 * `@types/node` onto this otherwise-Node-free package just for a checksum
 * that only needs to be STABLE, not attacker-resistant. */
function fnv1a32Reversed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = input.length - 1; i >= 0; i--) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** A stable 16-hex-char digest of an arbitrary string, used by
 * `pipeline`'s raw/generated checksums and by `verify.ts`'s determinism
 * check (rebuild into a temp dir, diff checksums). */
export function stableChecksum(input: string): string {
  return toHex32(fnv1a32(input)) + toHex32(fnv1a32Reversed(input));
}

/** `fnv1a32(seed) % 100`, in `[0, 100)` — the classifier's standard "roll a
 * percentage" primitive (sparse Spell-vs-Artifact split, effect bank
 * variant pick order). */
export function hashRoll(seed: string): number {
  return fnv1a32(seed) % 100;
}

/** Deterministically picks one element of `items` from `seed`. Throws on
 * an empty list rather than returning `undefined` — every call site
 * passes a statically non-empty pool, so an empty list here is a
 * programmer error worth surfacing immediately, not a case to silently
 * tolerate. */
export function hashPick<T>(seed: string, items: readonly T[]): T {
  if (items.length === 0) {
    throw new Error(
      `hashPick: cannot pick from an empty list (seed="${seed}")`,
    );
  }
  const index = fnv1a32(seed) % items.length;
  return items[index]!;
}
