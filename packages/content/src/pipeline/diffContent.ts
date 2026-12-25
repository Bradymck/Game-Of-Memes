import type { CardDefinition } from "@gom/engine";
import { stableStringify } from "./stableStringify";

/**
 * Per the plan's pipeline step: "diff.ts (new ids additive; changed
 * stats/effects/type on existing ids listed as review-required)". Pure
 * comparison of two definition sets (typically "what's currently
 * published" vs "what a fresh build produced") for one collection.
 */
export interface DiffEntry {
  id: string;
  reason: string;
}

export interface DiffResult {
  added: string[];
  removed: string[];
  /** An id present in both sets whose definition changed in a way that
   * needs human review before publishing — a stats/effects/type/keyword
   * change on a design players may already own copies of. */
  changed: DiffEntry[];
}

function describeChange(
  previous: CardDefinition,
  next: CardDefinition,
): string | undefined {
  const fields: (keyof CardDefinition)[] = [
    "type",
    "manaCost",
    "attack",
    "health",
    "durability",
    "rarity",
    "name",
  ];
  const changedFields = fields.filter(
    (field) => previous[field] !== next[field],
  );
  if (
    previous.keywords.slice().sort().join(",") !==
    next.keywords.slice().sort().join(",")
  ) {
    changedFields.push("keywords");
  }
  if (stableStringify(previous.effects) !== stableStringify(next.effects)) {
    changedFields.push("effects");
  }
  return changedFields.length > 0 ? changedFields.join(", ") : undefined;
}

export function diffContent(
  previous: readonly CardDefinition[],
  next: readonly CardDefinition[],
): DiffResult {
  const previousById = new Map(previous.map((d) => [d.id, d]));
  const nextById = new Map(next.map((d) => [d.id, d]));

  const added: string[] = [];
  const changed: DiffEntry[] = [];
  for (const [id, nextDef] of nextById) {
    const previousDef = previousById.get(id);
    if (!previousDef) {
      added.push(id);
      continue;
    }
    const reason = describeChange(previousDef, nextDef);
    if (reason) changed.push({ id, reason });
  }

  const removed: string[] = [];
  for (const id of previousById.keys()) {
    if (!nextById.has(id)) removed.push(id);
  }

  added.sort();
  removed.sort();
  changed.sort((a, b) => a.id.localeCompare(b.id));

  return { added, removed, changed };
}
