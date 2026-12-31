/**
 * Seeded, deterministic RNG. No `Math.random` anywhere — mulberry32 seeded
 * via an FNV-1a hash of the string seed. `MatchState.rngCursor` is the only
 * piece of RNG state that lives in match state; `createRng(seed, cursor)`
 * reconstructs the exact generator state by re-deriving from `seed` and
 * fast-forwarding `cursor` draws, so replay is a pure fold:
 * `commands.reduce(applyCommand, createMatch(...))`.
 */

export interface Rng {
  /** Next float in [0, 1). */
  next(): number;
  /** Next integer in [0, maxExclusive). */
  nextInt(maxExclusive: number): number;
  /** Total draws made so far (from the `cursor` this generator started at). */
  readonly cursor: number;
}

function fnv1a(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seedInt: number): () => number {
  let a = seedInt >>> 0;
  return function nextFloat(): number {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRng(seed: string, cursor = 0): Rng {
  const gen = mulberry32(fnv1a(seed));
  let drawCount = 0;

  // Fast-forward to `cursor` so this generator continues exactly where a
  // previous one (from the same seed) left off.
  for (let i = 0; i < cursor; i++) gen();
  drawCount = cursor;

  const next = (): number => {
    drawCount += 1;
    return gen();
  };

  const nextInt = (maxExclusive: number): number => {
    if (!Number.isFinite(maxExclusive) || maxExclusive <= 0) {
      throw new RangeError(
        `Rng.nextInt: maxExclusive must be a positive finite number, got ${maxExclusive}`,
      );
    }
    return Math.floor(next() * maxExclusive);
  };

  return {
    next,
    nextInt,
    get cursor() {
      return drawCount;
    },
  };
}

/** Pure Fisher-Yates: never mutates `array`, returns a new shuffled array. */
export function fisherYates<T>(array: readonly T[], rng: Rng): T[] {
  const result = array.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = rng.nextInt(i + 1);
    const tmp = result[i]!;
    result[i] = result[j]!;
    result[j] = tmp;
  }
  return result;
}
