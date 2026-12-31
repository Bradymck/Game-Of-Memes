/**
 * Canonical, deterministic serialization for hashing `MatchState`. Pure TS,
 * no `JSON.stringify` (whose key order is insertion-order-dependent and not
 * a stable contract across engines/versions) and no platform crypto module
 * — golden replay hashing must work identically in any JS runtime.
 */

/** Recursively stringifies `value` with object keys sorted lexicographically
 * and array element order preserved as-is (array order is meaningful game
 * state — zones are ordered — so it is never touched). Two structurally
 * identical values (regardless of the order their object keys were
 * originally inserted in) always produce byte-identical output. */
export function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";

  const t = typeof value;

  if (t === "string") return JSON.stringify(value);

  if (t === "number") {
    const n = value as number;
    if (!Number.isFinite(n)) {
      throw new Error(
        `canonicalStringify: non-finite number (${n}) cannot be canonically serialized`,
      );
    }
    return String(n);
  }

  if (t === "boolean") return value ? "true" : "false";

  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(",")}]`;
  }

  if (t === "object") {
    const obj = value as Record<string, unknown>;
    // Drop `undefined`-valued keys entirely rather than serializing them
    // as `"k":null` — `Object.keys` doesn't skip a key just because its
    // value is `undefined`, so without this filter an object with an
    // absent optional field (`{}`) and one with that field explicitly set
    // to `undefined` (`{k: undefined}`) would canonicalize identically to
    // one with it explicitly `null` (`{k: null}`), even though those are
    // three different values. Only object keys get this treatment — an
    // array's `undefined` ELEMENTS still serialize as `"null"` below
    // (dropping one would shift every later index's meaning, which a
    // missing key never does).
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    const parts = keys.map(
      (k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`,
    );
    return `{${parts.join(",")}}`;
  }

  throw new Error(
    `canonicalStringify: unsupported value of type "${t}" (functions, bigint, and symbols are not valid match-state content)`,
  );
}

const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

/** Pure FNV-1a over a string's UTF-16 code units, using BigInt for a real
 * 64-bit accumulator (no `crypto`, no platform hashing API). Each code unit
 * is folded in as two bytes (low then high) rather than truncated to one,
 * so the full 0-65535 range of `charCodeAt` contributes every bit instead
 * of silently losing the high byte for any code unit above 0xFF. */
export function fnv1a64(input: string): bigint {
  let hash = FNV_OFFSET_BASIS_64;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    hash ^= BigInt(code & 0xff);
    hash = (hash * FNV_PRIME_64) & MASK_64;
    hash ^= BigInt((code >> 8) & 0xff);
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  return hash;
}

/** Canonical hash of a `MatchState` (or any value): `canonicalStringify`
 * then FNV-1a 64-bit, rendered as a fixed-width 16-hex-digit string.
 * `replay()` and the golden fixtures use this as the single source of
 * truth for "did the final state change". */
export function hashState(state: unknown): string {
  return fnv1a64(canonicalStringify(state)).toString(16).padStart(16, "0");
}
