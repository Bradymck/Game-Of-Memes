import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { applyCommand, createMatch, legalCommands } from "../src/engine";
import { view } from "../src/view";
import { projectEvents } from "../src/projectEvents";
import { hashState } from "../src/serialize";
import { replay } from "../src/sim/replay";
import { DEFAULT_RULESET } from "../src/constants";
import type { Command } from "../src/types/commands";
import type { CardInstance, MatchState, ZoneName } from "../src/types/state";
import { cycledDeck, TEST_DEFINITIONS } from "./fixtures/content";
import { makeContext } from "./fixtures/harness";

const P1 = "p1";
const P2 = "p2";
const ALL_ZONES: ZoneName[] = ["deck", "hand", "board", "graveyard", "secret"];

/**
 * Deep-freezes `value` (and everything reachable from it) so any accidental
 * mutation anywhere in `applyCommand`'s call graph throws immediately —
 * the "immutability" invariant. This freezes the REAL state object we're
 * about to hand to `applyCommand` (not a separate clone), so a mutation
 * attempt on the actual argument throws right away. Already-frozen
 * subtrees (very common here: `rules/zones.ts::updatePlayer` reuses the
 * untouched player's object by reference every call) short-circuit
 * immediately, so refreezing the same state repeatedly across steps stays
 * cheap.
 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/** Every instanceId currently occupying some zone/artifact-slot, mapped to
 * how many places it appears — used to assert "exactly one zone" (or the
 * artifact slot) rather than "board membership" alone, and to catch
 * duplication bugs a naive board-only check would miss. */
function instanceLocationCounts(state: MatchState): Map<string, number> {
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

/** All instanceIds that were EVER dealt into a deck at `createMatch` time
 * (`${playerId}-${index}`) or minted later by the `summon` effect primitive
 * (`${playerId}-summon-${n}`, tracked via `nextInstanceSeq`) — i.e. every
 * instanceId that should ever be findable anywhere in `state`, used to
 * assert no instance silently vanishes (appears in 0 locations) or
 * duplicates (appears in >1 — the exactly-one-zone check above). */
function allKnownInstanceIds(state: MatchState, deckSize: number): Set<string> {
  const ids = new Set<string>();
  for (const playerId of Object.keys(state.players)) {
    for (let i = 0; i < deckSize; i++) ids.add(`${playerId}-${i}`);
    for (let i = 0; i < state.nextInstanceSeq; i++) {
      ids.add(`${playerId}-summon-${i}`);
    }
  }
  return ids;
}

function heroHealths(state: MatchState): Record<string, number> {
  const out: Record<string, number> = {};
  for (const playerId of Object.keys(state.players)) {
    out[playerId] = state.players[playerId]!.heroHealth;
  }
  return out;
}

/** Collects every instanceId that appears anywhere (any of the id-shaped
 * fields, any depth) in a `PlayerView` or a `MatchEvent[]`, for the
 * no-hidden-leak checks. */
function idsAppearingIn(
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

describe("engine invariants over random legal playthroughs", () => {
  it("holds every listed invariant after each step of a random legal command sequence", () => {
    const ctx = makeContext();
    const defIds = TEST_DEFINITIONS.map((d) => d.id);
    const deckSize = DEFAULT_RULESET.deckSize;

    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }),
        fc.array(fc.nat(1000), { minLength: 5, maxLength: 60 }),
        (seed, picks) => {
          const createInput = {
            matchId: "invariants-match",
            seed,
            players: [
              { id: P1, deck: cycledDeck(defIds, deckSize) },
              { id: P2, deck: cycledDeck(defIds, deckSize) },
            ] as [
              { id: string; deck: string[] },
              { id: string; deck: string[] },
            ],
          };

          const created = createMatch(createInput, ctx);
          let state = created.state;
          const knownIds = allKnownInstanceIds(state, deckSize);
          const appliedCommands: Command[] = [];

          for (const pick of picks) {
            if (state.phase === "gameOver") break;

            const pool = [
              ...legalCommands(state, P1, ctx),
              ...legalCommands(state, P2, ctx),
            ];
            if (pool.length === 0) break;
            const command = pool[pick % pool.length]!;

            // --- immutability: freeze the real state, then apply -----------
            deepFreeze(state);
            const result = applyCommand(state, command, ctx);

            expect(result.ok).toBe(true);
            if (!result.ok) break;
            appliedCommands.push(command);
            const nextState = result.state;
            const events = result.events;

            // --- mana within [0, maxMana]; board/hand within caps ---------
            for (const playerId of Object.keys(nextState.players)) {
              const p = nextState.players[playerId]!;
              expect(p.mana).toBeGreaterThanOrEqual(0);
              expect(p.mana).toBeLessThanOrEqual(p.maxMana);
              expect(p.maxMana).toBeLessThanOrEqual(nextState.ruleset.maxMana);
              expect(p.zones.board.length).toBeLessThanOrEqual(
                nextState.ruleset.boardCap,
              );
              expect(p.zones.hand.length).toBeLessThanOrEqual(
                nextState.ruleset.handCap,
              );
            }

            // --- every instanceId in exactly one zone/slot; none vanish ---
            const locations = instanceLocationCounts(nextState);
            for (const count of locations.values()) {
              expect(count).toBe(1);
            }
            for (const id of allKnownInstanceIds(nextState, deckSize)) {
              knownIds.add(id);
            }
            for (const id of knownIds) {
              expect(locations.has(id)).toBe(true);
            }

            // --- hero health changes only via named events -----------------
            const beforeHealths = heroHealths(state);
            const afterHealths = heroHealths(nextState);
            for (const playerId of Object.keys(afterHealths)) {
              if (beforeHealths[playerId] !== afterHealths[playerId]) {
                const hasHeroHealthEvent = events.some(
                  (e) =>
                    (e.type === "DamageDealt" &&
                      e.targetPlayerId === playerId) ||
                    (e.type === "HealApplied" &&
                      e.targetPlayerId === playerId) ||
                    (e.type === "FatigueDamage" && e.playerId === playerId),
                );
                expect(hasHeroHealthEvent).toBe(true);
              }
            }

            // --- MatchEnded iff a hero <= 0 or concede ---------------------
            const matchEndedEvents = events.filter(
              (e) => e.type === "MatchEnded",
            );
            if (nextState.phase === "gameOver" && state.phase !== "gameOver") {
              expect(matchEndedEvents.length).toBeGreaterThanOrEqual(1);
              const reason = matchEndedEvents[0]!.reason;
              const aHeroIsDead = Object.values(nextState.players).some(
                (p) => p.heroHealth <= 0,
              );
              expect(reason === "concede" || aHeroIsDead).toBe(true);
            }
            if (matchEndedEvents.length > 0) {
              expect(nextState.phase).toBe("gameOver");
            }

            // --- no hidden-info leak: view() and projectEvents() -----------
            for (const viewerId of [P1, P2]) {
              const opponentId = viewerId === P1 ? P2 : P1;
              const hiddenIds = new Set([
                ...nextState.players[opponentId]!.zones.hand.map(
                  (c: CardInstance) => c.instanceId,
                ),
                ...nextState.players[opponentId]!.zones.deck.map(
                  (c: CardInstance) => c.instanceId,
                ),
              ]);

              const viewerView = view(nextState, viewerId, ctx);
              const viewerIds = idsAppearingIn(viewerView);
              for (const hiddenId of hiddenIds) {
                expect(viewerIds.has(hiddenId)).toBe(false);
              }
              const serializedView = JSON.stringify(viewerView);
              expect(serializedView.includes('"seed"')).toBe(false);
              expect(serializedView.includes('"rngCursor"')).toBe(false);

              const projected = projectEvents(events, viewerId);
              const projectedIds = idsAppearingIn(projected);
              for (const hiddenId of hiddenIds) {
                expect(projectedIds.has(hiddenId)).toBe(false);
              }
            }

            state = nextState;
          }

          // --- determinism: replaying the same seed + the exact command
          // log actually applied above yields the same canonical hash,
          // via the real (separately-tested) `replay()` fold.
          const replayed = replay(createInput, appliedCommands, ctx);
          expect(replayed.ok).toBe(true);
          if (replayed.ok) {
            expect(replayed.hash).toBe(hashState(state));
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
