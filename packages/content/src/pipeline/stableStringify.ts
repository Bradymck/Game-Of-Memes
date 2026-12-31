/**
 * Deterministic JSON serialization: object keys are sorted recursively so
 * two structurally-identical values always produce byte-identical output
 * regardless of property insertion order. Arrays are NOT reordered — a
 * caller that needs array order to be insertion-independent (e.g. a list
 * of definitions) must sort the array itself before calling this
 * (`buildContent.ts` sorts every definitions array by `id` for exactly
 * this reason). Used for content checksums (`classifier/hash.ts`'s
 * `stableChecksum`) and `verify.ts`'s determinism check — never for
 * anything actually written to disk as the committed JSON (committed
 * files use ordinary `JSON.stringify(..., null, 2)` for human-readable
 * diffs; this function is only for HASHING).
 */
export function stableStringify(value: unknown): string {
  return serialize(value);
}

function serialize(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(serialize).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    const entries = keys.map(
      (key) =>
        `${JSON.stringify(key)}:${serialize((value as Record<string, unknown>)[key])}`,
    );
    return `{${entries.join(",")}}`;
  }
  // Functions/symbols/etc. never appear in content data.
  return JSON.stringify(String(value));
}
