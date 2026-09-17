export type { AIPolicy } from "./policy";
export { buildCandidates } from "./candidates";
export { createEasyPolicy } from "./difficulties/easy";
export { createNormalPolicy } from "./difficulties/normal";
export { createHardPolicy } from "./difficulties/hard";

import type { AIPolicy } from "./policy";
import { createEasyPolicy } from "./difficulties/easy";
import { createNormalPolicy } from "./difficulties/normal";
import { createHardPolicy } from "./difficulties/hard";

export type Difficulty = "easy" | "normal" | "hard";

/**
 * Factory, not a singleton: each call builds a FRESH `AIPolicy` instance.
 * `easy`'s policy closes over per-turn skip-decision state (see
 * `difficulties/easy.ts`) that must not be shared between two seats — a
 * mirror match where both sides play "easy" needs two independent policy
 * instances, not one function whose skip memory both players fight over.
 * Callers (a local single-player match, `packages/engine/sim/aiVsAi.ts`,
 * the sim CLI) call this once per seat at match start and reuse the
 * returned function for that seat's whole match.
 */
export function getPolicy(difficulty: Difficulty): AIPolicy {
  switch (difficulty) {
    case "easy":
      return createEasyPolicy();
    case "normal":
      return createNormalPolicy();
    case "hard":
      return createHardPolicy();
    default: {
      const exhaustive: never = difficulty;
      throw new Error(`getPolicy: unknown difficulty "${exhaustive}"`);
    }
  }
}
