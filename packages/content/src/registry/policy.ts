import type { RegistryPolicy } from "./schema";

/**
 * Whether a contract implements the VibeMarket `BoosterDropV2` interface,
 * per the plan's registry policy rule: "`generic` is only available to
 * contracts implementing the `BoosterDropV2` interface, detected by a
 * successful `getTokenRarity` call during ingest; unknown contracts are
 * blocked until reviewed." Detection itself is `pipeline/ingest.ts`'s job
 * (it has the chain client); this module only encodes the resulting
 * POLICY DECISION as a pure function so ingest, `verify.ts`, and this
 * package's tests all apply the exact same rule.
 */
export type InterfaceDetection = "confirmed" | "failed" | "not-attempted";

/**
 * The registry entry's AUTHORED `policy` is a human's reviewed intent
 * ("this collection should be generic/allowlisted once we've confirmed
 * it's a real BoosterDropV2 contract"), not itself proof of the interface.
 * This function is the enforcement point: an authored `"generic"` or
 * `"allowlisted"` policy is only honored when the interface was actually
 * confirmed; otherwise it's downgraded to `"blocked"` regardless of what
 * the JSON file says, so a stale or mistaken registry entry can never
 * grant classifier access to a contract nothing has verified.
 * `"blocked"` stays `"blocked"` no matter what ingest found — a block is
 * never auto-upgraded, only a human editing the registry file does that.
 */
export function resolveEffectivePolicy(
  authoredPolicy: RegistryPolicy,
  interfaceDetection: InterfaceDetection,
): RegistryPolicy {
  if (authoredPolicy === "blocked") return "blocked";
  return interfaceDetection === "confirmed" ? authoredPolicy : "blocked";
}

/** True for either non-blocked policy — the two states in which the
 * classifier is allowed to produce definitions for a collection at all.
 * `"allowlisted"` vs `"generic"` distinguishes REVIEW DEPTH (allowlisted
 * collections have curated `traitMappingRules`), not eligibility. */
export function isClassifiable(policy: RegistryPolicy): boolean {
  return policy !== "blocked";
}
