import type { EngineContext } from "../types/cards";
import type { Command } from "../types/commands";
import type { MatchEvent } from "../types/events";
import type {
  CardInstance,
  MatchState,
  PlayerId,
  ZoneName,
} from "../types/state";
import { view } from "../view";
import { projectEvents } from "../projectEvents";

/**
 * The pure, reusable half of `__tests__/invariants.property.test.ts`'s
 * per-step checks. Originally inlined directly in that fast-check property;
 * extracted here so `packages/ai/sim/aiVsAi.ts`'s headless AI-vs-AI harness can run the
 * EXACT SAME checks against every command it applies, instead of a second,
 * driftable copy. The property test now imports from here too — one
 * implementation, two callers (a single random-legal-playthrough property
 * test, and a many-thousand-match simulation).
 *
 * Deliberately NOT included here: `deepFreeze`'s mutation-testing trick
 * (fast-check-specific, not a "does this state satisfy invariant X" check)
 * and the `replay()`-based end-of-run determinism assertion (that's a
 * whole-run check over an accumulated command log, not a per-step one —
 * `packages/ai/sim/aiVsAi.ts` doesn't keep a growing command log per match, so it isn't
 * a fit for this module's per-step shape).
 */

export const ALL_ZONES: ZoneName[] = [
  "deck",
  "hand",
  "board",
  "graveyard",
  "secret",
];

/** Every instanceId currently occupying some zone/artifact-slot, mapped to
 * how many places it appears — used to assert "exactly one zone" (or the
 * artifact slot) rather than "board membership" alone. */
export function instanceLocationCounts(state: MatchState): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const playerId of Object.keys(state.players)) {
    const player = state.players[playerId]!;
    for (const zone of ALL_ZONES) {
      for (const card of player.zones[zone]) bump(card.instanceId);
    }
    if (player.artifact) bump(player.artifact.instanceId);
  }
  return counts;
}

/**
 * Every instanceId currently locatable anywhere in `state` — the starting
 * point for the "nothing vanishes" check below.
 *
 * CORRECTNESS NOTE (found while wiring up `packages/ai/sim/aiVsAi.ts`, fixed here): an
 * earlier version of this function tried to PREDICT summoned ids from
 * `state.nextInstanceSeq` alone, looping `${playerId}-summon-${i}` for
 * every `i` up to the counter for BOTH players. That's wrong —
 * `nextInstanceSeq` is one counter SHARED across both players
 * (`effects/resolveQueue.ts`'s `summon` case reads/increments the same
 * `state.nextInstanceSeq` regardless of which player's minion is
 * summoning), so each seq value is consumed by exactly ONE controller, not
 * both. Predicting a full `0..nextInstanceSeq` range for every player
 * fabricates ids like `"B-summon-0"` that were never actually minted
 * whenever `"A-summon-0"` was the real one — a false "vanished" positive
 * the instant both players had summoned at least once in the same match.
 * Tracking ids empirically (whatever `instanceLocationCounts` actually
 * finds) sidesteps the id-naming scheme entirely and can't drift from
 * reality: an instance is "known" the moment it's first observed
 * somewhere, full stop. */
export function allKnownInstanceIds(state: MatchState): Set<string> {
  return new Set(instanceLocationCounts(state).keys());
}

export function heroHealths(state: MatchState): Record<PlayerId, number> {
  const out: Record<PlayerId, number> = {};
  for (const playerId of Object.keys(state.players)) {
    out[playerId] = state.players[playerId]!.heroHealth;
  }
  return out;
}

/** Collects every instanceId that appears anywhere (any of the id-shaped
 * fields, any depth) in a `PlayerView` or a `MatchEvent[]` — used by the
 * no-hidden-leak checks below. */
export function idsAppearingIn(
  value: unknown,
  acc: Set<string> = new Set(),
): Set<string> {
  if (value === null || value === undefined) return acc;
  if (Array.isArray(value)) {
    for (const item of value) idsAppearingIn(item, acc);
    return acc;
  }
  if (typeof value === "object") {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (
        (key === "instanceId" ||
          key === "definitionId" ||
          key === "attackerInstanceId" ||
          key === "sourceInstanceId" ||
          key === "targetInstanceId") &&
        typeof val === "string"
      ) {
        acc.add(val);
      }
      idsAppearingIn(val, acc);
    }
  }
  return acc;
}

export type InvariantCode =
  | "MANA_OUT_OF_RANGE"
  | "MAX_MANA_OVER_RULESET_CAP"
  | "BOARD_OVER_CAP"
  | "HAND_OVER_CAP"
  | "INSTANCE_NOT_IN_EXACTLY_ONE_ZONE"
  | "INSTANCE_VANISHED"
  | "HERO_HEALTH_CHANGED_WITHOUT_EVENT"
  | "MATCH_ENDED_WITHOUT_VALID_REASON"
  | "GAME_OVER_WITHOUT_MATCH_ENDED_EVENT"
  | "HIDDEN_INSTANCE_LEAKED_IN_VIEW"
  | "HIDDEN_INSTANCE_LEAKED_IN_EVENTS"
  | "SEED_LEAKED_IN_VIEW"
  | "RNG_CURSOR_LEAKED_IN_VIEW";

export interface InvariantViolation {
  code: InvariantCode;
  message: string;
}

/**
 * Runs every stage-3 invariant against one `applyCommand` transition
 * (`before` -> `after`, the `events` it produced). `knownIds` is threaded
 * in and mutated (ids from `after` are folded in before returning) so a
 * caller stepping through a whole match accumulates it across calls exactly
 * like the property test's local `knownIds` variable did — every instance
 * that has ever existed must remain locatable in exactly one zone forever
 * after.
 *
 * Never throws and never uses `expect()` — returns a plain list of
 * violations so both a vitest property test (which can assert
 * `violations.toEqual([])`) and a non-test simulation harness (which just
 * wants an integer count) can consume it.
 */
export function checkStepInvariants(
  before: MatchState,
  after: MatchState,
  events: MatchEvent[],
  ctx: EngineContext,
  knownIds: Set<string>,
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];

  // --- mana within [0, maxMana]; maxMana within ruleset cap; board/hand caps
  for (const playerId of Object.keys(after.players)) {
    const p = after.players[playerId]!;
    if (p.mana < 0 || p.mana > p.maxMana) {
      violations.push({
        code: "MANA_OUT_OF_RANGE",
        message: `"${playerId}" mana ${p.mana} outside [0, ${p.maxMana}]`,
      });
    }
    if (p.maxMana > after.ruleset.maxMana) {
      violations.push({
        code: "MAX_MANA_OVER_RULESET_CAP",
        message: `"${playerId}" maxMana ${p.maxMana} exceeds ruleset cap ${after.ruleset.maxMana}`,
      });
    }
    if (p.zones.board.length > after.ruleset.boardCap) {
      violations.push({
        code: "BOARD_OVER_CAP",
        message: `"${playerId}" board length ${p.zones.board.length} exceeds cap ${after.ruleset.boardCap}`,
      });
    }
    if (p.zones.hand.length > after.ruleset.handCap) {
      violations.push({
        code: "HAND_OVER_CAP",
        message: `"${playerId}" hand length ${p.zones.hand.length} exceeds cap ${after.ruleset.handCap}`,
      });
    }
  }

  // --- every instanceId in exactly one zone/slot; none vanish -------------
  const locations = instanceLocationCounts(after);
  for (const [id, count] of locations) {
    if (count !== 1) {
      violations.push({
        code: "INSTANCE_NOT_IN_EXACTLY_ONE_ZONE",
        message: `"${id}" appears in ${count} zones/slots (expected exactly 1)`,
      });
    }
  }
  // (`allKnownInstanceIds(after)` would recompute the exact same map
  // `locations` already is — reuse it directly instead.)
  for (const id of locations.keys()) {
    knownIds.add(id);
  }
  for (const id of knownIds) {
    if (!locations.has(id)) {
      violations.push({
        code: "INSTANCE_VANISHED",
        message: `"${id}" is not present in any zone/slot`,
      });
    }
  }

  // --- hero health changes only via named events ---------------------------
  const beforeHealths = heroHealths(before);
  const afterHealths = heroHealths(after);
  for (const playerId of Object.keys(afterHealths)) {
    if (beforeHealths[playerId] !== afterHealths[playerId]) {
      const hasHeroHealthEvent = events.some(
        (e) =>
          (e.type === "DamageDealt" && e.targetPlayerId === playerId) ||
          (e.type === "HealApplied" && e.targetPlayerId === playerId) ||
          (e.type === "FatigueDamage" && e.playerId === playerId),
      );
      if (!hasHeroHealthEvent) {
        violations.push({
          code: "HERO_HEALTH_CHANGED_WITHOUT_EVENT",
          message: `"${playerId}" heroHealth changed from ${beforeHealths[playerId]} to ${afterHealths[playerId]} without a DamageDealt/HealApplied/FatigueDamage event`,
        });
      }
    }
  }

  // --- MatchEnded iff a hero <= 0 or concede -------------------------------
  const matchEndedEvents = events.filter((e) => e.type === "MatchEnded");
  if (after.phase === "gameOver" && before.phase !== "gameOver") {
    if (matchEndedEvents.length === 0) {
      violations.push({
        code: "GAME_OVER_WITHOUT_MATCH_ENDED_EVENT",
        message: "phase transitioned to gameOver without a MatchEnded event",
      });
    } else {
      const { reason, winnerId } = matchEndedEvents[0]!;
      const aHeroIsDead = Object.values(after.players).some(
        (p) => p.heroHealth <= 0,
      );
      // Each reason has its own structural signature — checked instead of
      // the old blanket "concede is always fine, everything else needs a
      // dead hero" rule, which would have silently accepted a "timeout" or
      // "aborted" reason with no dead hero and no basis for its winnerId
      // either. `Timeout`/`Abort` are server-only commands (see
      // `types/commands.ts`); this can't inspect which command actually
      // ran (this function only sees state + events), so it checks the
      // one thing every reason's OWN engine branch guarantees about
      // `winnerId` — the closest a state-only invariant can get to "the
      // matching command was applied" without threading the command
      // itself through this API.
      const validByReason =
        reason === "hero_death"
          ? aHeroIsDead
          : reason === "concede" || reason === "timeout"
            ? winnerId !== null
            : reason === "aborted"
              ? winnerId === null
              : false;
      if (!validByReason) {
        violations.push({
          code: "MATCH_ENDED_WITHOUT_VALID_REASON",
          message: `MatchEnded reason "${reason}" (winnerId ${JSON.stringify(winnerId)}) is not a valid combination`,
        });
      }
    }
  }
  if (matchEndedEvents.length > 0 && after.phase !== "gameOver") {
    violations.push({
      code: "MATCH_ENDED_WITHOUT_VALID_REASON",
      message: "MatchEnded event emitted but phase is not gameOver",
    });
  }

  // --- no hidden-info leak: view() and projectEvents() ---------------------
  //
  // `hiddenIds` is built from the BEFORE state, not the after state. Using
  // "after" (the original approach) means an id that LEFT the opponent's
  // hand/deck during this exact step is silently excluded from the check
  // entirely — not confirmed safe, just never looked at — because by the
  // time `after` is inspected it's already sitting in a public zone. That
  // gives zero signal for the one moment a leak is actually possible: the
  // instant a card stops being hidden. `projectEvents.ts`'s own redaction
  // table has already reasoned through every event that legitimately moves
  // a card out of a hidden zone this way — `CardPlayed`/`MinionSummoned`
  // (a player voluntarily plays their own hand card) and `CardBurned`
  // (Hearthstone-style: a card discarded for a full hand is revealed to
  // both players, "PUBLIC, always" per that table) — so ids named by one
  // of those three event types this step are expected in the view/events
  // and are excluded from the leak check below; anything else that
  // disappears from a hidden zone without one of those events backing it
  // is exactly the class of bug this check exists to catch.
  const playerIds = Object.keys(after.players);
  for (const viewerId of playerIds) {
    const opponentId = playerIds.find((id) => id !== viewerId);
    if (!opponentId) continue;
    const hiddenInstanceIds = new Set([
      ...before.players[opponentId]!.zones.hand.map(
        (c: CardInstance) => c.instanceId,
      ),
      ...before.players[opponentId]!.zones.deck.map(
        (c: CardInstance) => c.instanceId,
      ),
    ]);
    const hiddenDefinitionIds = new Set([
      ...before.players[opponentId]!.zones.hand.map(
        (c: CardInstance) => c.definitionId,
      ),
      ...before.players[opponentId]!.zones.deck.map(
        (c: CardInstance) => c.definitionId,
      ),
    ]);

    const legitimatelyRevealedInstanceIds = new Set<string>();
    const legitimatelyRevealedDefinitionIds = new Set<string>();
    for (const event of events) {
      if (
        event.type === "CardPlayed" ||
        event.type === "MinionSummoned" ||
        event.type === "CardBurned"
      ) {
        legitimatelyRevealedInstanceIds.add(event.instanceId);
        legitimatelyRevealedDefinitionIds.add(event.definitionId);
      }
    }

    const checkableInstanceIds = [...hiddenInstanceIds].filter(
      (id) => !legitimatelyRevealedInstanceIds.has(id),
    );

    // A definitionId is only meaningful to flag as leaked when NO copy of
    // it has ever legitimately gone public for this opponent — a deck can
    // (and in the sim/AI content set routinely does) hold two copies of
    // the same definitionId; once the opponent plays one, "this opponent
    // has a <definitionId>" is public knowledge on its own merits and
    // stays that way for the rest of the match, regardless of whether a
    // second hidden copy remains. `alreadyPubliclyKnownDefinitionIds`
    // captures every definitionId sitting in one of the opponent's public
    // zones in the BEFORE state (board/graveyard/artifact) — i.e.
    // everything that was ALREADY public before this step, from some
    // earlier reveal.
    //
    // CORRECTNESS NOTE (tautology found in review, fixed here): this used
    // to read from `after` (excluding whatever `legitimatelyRevealedInstanceIds`
    // named) instead of `before`. But `after`'s opponent board/graveyard/
    // artifact is the EXACT SAME set `opponentDefinitionIdsInView` below
    // reads from — so any definitionId that leaked into a public zone was,
    // by construction, always already a member of "already publicly
    // known" the moment it leaked, subtracting itself out of
    // `checkableDefinitionIds` before the comparison against
    // `opponentDefinitionIdsInView` ever ran. Nothing could ever be
    // flagged. Building this set from `before` instead means a
    // definitionId only escapes the check if it was ALREADY public prior
    // to this step, or is legitimately revealed by a public event this
    // step (`legitimatelyRevealedDefinitionIds` below) — not merely
    // because it happens to be sitting in a public zone right now, which
    // is exactly the thing under test.
    const beforeOpponent = before.players[opponentId]!;
    const alreadyPubliclyKnownDefinitionIds = new Set([
      ...beforeOpponent.zones.board.map((c: CardInstance) => c.definitionId),
      ...beforeOpponent.zones.graveyard.map(
        (c: CardInstance) => c.definitionId,
      ),
      ...(beforeOpponent.artifact
        ? [beforeOpponent.artifact.definitionId]
        : []),
    ]);
    const checkableDefinitionIds = [...hiddenDefinitionIds].filter(
      (id) =>
        !legitimatelyRevealedDefinitionIds.has(id) &&
        !alreadyPubliclyKnownDefinitionIds.has(id),
    );

    const viewerView = view(after, viewerId, ctx);
    const viewerIds = idsAppearingIn(viewerView);
    for (const hiddenId of checkableInstanceIds) {
      if (viewerIds.has(hiddenId)) {
        violations.push({
          code: "HIDDEN_INSTANCE_LEAKED_IN_VIEW",
          message: `"${viewerId}"'s view names hidden instance "${hiddenId}"`,
        });
      }
    }
    // Definition ids are catalog knowledge, not per-instance secrets — the
    // SAME definitionId legitimately appears on the viewer's own cards,
    // the opponent's already-public cards, and a still-hidden opponent
    // copy all at once whenever a deck holds more than one copy of a
    // design (routine in this test/sim content — `repeatedDeck`, and any
    // deck sampled with the plan's 2-per-common/rare/epic cap). Scanning
    // the WHOLE view (`viewerIds`, built for the instance check above)
    // would flag that overlap as a "leak" constantly. What's actually
    // checkable is narrower: does `viewerView.opponent`'s public card data
    // — the only place a fact about THIS opponent's cards can legitimately
    // live — name a definitionId this opponent has never revealed a copy
    // of.
    const opponentDefinitionIdsInView = new Set([
      ...viewerView.opponent.board.map((m) => m.definitionId),
      ...viewerView.opponent.graveyard.map((c) => c.definitionId),
      ...(viewerView.opponent.artifact
        ? [viewerView.opponent.artifact.definitionId]
        : []),
    ]);
    for (const hiddenDefinitionId of checkableDefinitionIds) {
      if (opponentDefinitionIdsInView.has(hiddenDefinitionId)) {
        violations.push({
          code: "HIDDEN_INSTANCE_LEAKED_IN_VIEW",
          message: `"${viewerId}"'s view names hidden definition "${hiddenDefinitionId}" for opponent "${opponentId}"`,
        });
      }
    }

    // Recursive key-name walk, not `JSON.stringify(...).includes('"seed"')`
    // — a substring match is both too loose (would false-positive on any
    // unrelated field whose name merely CONTAINS "seed"/"rngCursor") and
    // too fragile (depends on exact JSON punctuation/escaping) compared to
    // asserting no object anywhere in the view actually carries that key.
    const viewKeys = keyNamesAppearingIn(viewerView);
    if (viewKeys.has("seed")) {
      violations.push({
        code: "SEED_LEAKED_IN_VIEW",
        message: `"${viewerId}"'s view carries a "seed" key`,
      });
    }
    if (viewKeys.has("rngCursor")) {
      violations.push({
        code: "RNG_CURSOR_LEAKED_IN_VIEW",
        message: `"${viewerId}"'s view carries a "rngCursor" key`,
      });
    }

    const projected = projectEvents(events, viewerId);
    const projectedIds = idsAppearingIn(projected);
    for (const hiddenId of checkableInstanceIds) {
      if (projectedIds.has(hiddenId)) {
        violations.push({
          code: "HIDDEN_INSTANCE_LEAKED_IN_EVENTS",
          message: `"${viewerId}"'s projected events name hidden instance "${hiddenId}"`,
        });
      }
    }
    // No definitionId check against the projected EVENTS list: unlike the
    // view (scopable to `viewerView.opponent`), an event carrying a
    // definitionId (`CardPlayed`/`MinionSummoned`/`CardBurned`/`CardDrawn`)
    // is not reliably attributable to "this specific opponent's still-
    // hidden card" without re-deriving per-event ownership from scratch,
    // and `idsAppearingIn(projected)` mixes in the viewer's own events —
    // the same catalog-sharing false positive as above. `CardDrawn` is the
    // only event type `projectEvents` ever redacts, and its redacted form
    // already strips BOTH `instanceId` and `definitionId` together, so the
    // instance-level check right above already catches a regression there.
  }

  return violations;
}

/** Every key name that appears anywhere in `value` (objects and arrays, any
 * depth) — used for the `seed`/`rngCursor` checks above instead of a
 * `JSON.stringify(...).includes(...)` substring match. Mirrors
 * `__tests__/view.test.ts`'s local `allKeysDeep` helper. */
function keyNamesAppearingIn(
  value: unknown,
  acc: Set<string> = new Set(),
): Set<string> {
  if (value === null || value === undefined) return acc;
  if (Array.isArray(value)) {
    for (const item of value) keyNamesAppearingIn(item, acc);
    return acc;
  }
  if (typeof value === "object") {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      acc.add(key);
      keyNamesAppearingIn(val, acc);
    }
  }
  return acc;
}

/** Convenience used only for typing candidate/legal-command relationships
 * elsewhere (e.g. `packages/ai`'s test suite): re-exported so callers don't
 * need a second import path for `Command` alongside this module. */
export type { Command };
