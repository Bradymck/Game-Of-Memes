import { describe, expect, it } from "vitest";
import {
  DEFAULT_RULESET,
  applyCommand,
  createMatch,
  createRng,
  view,
} from "@gom/engine";
import { buildCandidates, getPolicy, type Difficulty } from "@gom/ai";
import { fullCatalogRegistry, getAiDeck, getStarterDeck } from "@/lib/decks";

const HARMFUL_EFFECTS = new Set(["destroy", "freeze", "silence", "dealDamage"]);
const DIFFICULTIES: readonly Difficulty[] = ["easy", "normal", "hard"];
// 150 matches per difficulty (450 total) runs in ~2s while covering real
// starter-vs-full-catalog solo decks across all three AI levels.
const MATCHES_PER_DIFFICULTY = 150;

describe("AI own-goal simulation (starter vs full-catalog decks)", () => {
  it("never casts harmful targeted cards on itself or helpful ones on the player, and every match completes without stalling", () => {
    const registry = fullCatalogRegistry([]);
    const ctx = { content: registry };
    const summary: Record<
      string,
      {
        matches: number;
        targetedPlays: number;
        matchesWithOwnGoal: number;
        breakdown: Record<string, number>;
      }
    > = {};
    let totalOwnGoals = 0;

    for (const level of DIFFICULTIES) {
      let targetedPlays = 0;
      const matchesWithOwnGoal = new Set<number>();
      const breakdown: Record<string, number> = {};

      for (let seed = 0; seed < MATCHES_PER_DIFFICULTY; seed++) {
        let state = createMatch(
          {
            matchId: `own-goal-${level}-${seed}`,
            seed: `s${seed}`,
            ruleset: DEFAULT_RULESET,
            players: [
              { id: "human", deck: getStarterDeck(`h${seed}`).deck },
              { id: "ai", deck: getAiDeck(`a${seed}`).deck },
            ],
          },
          ctx,
        ).state;

        const policies = {
          human: getPolicy("normal"),
          ai: getPolicy(level),
        };
        const rngs = {
          human: createRng(`h${seed}`, 0),
          ai: createRng(`a${seed}`, 0),
        };

        let steps = 0;
        for (; steps < 600 && state.phase !== "gameOver"; steps++) {
          const who: "human" | "ai" =
            state.phase === "mulligan"
              ? !state.players.human!.hasMulliganed
                ? "human"
                : "ai"
              : (state.activePlayerId as "human" | "ai");
          const currentView = view(state, who, ctx);
          const candidates = buildCandidates(currentView);
          if (candidates.length === 0) break;

          const cmd = policies[who](currentView, candidates, rngs[who]);
          if (
            who === "ai" &&
            cmd.type === "PlayCard" &&
            cmd.target !== undefined
          ) {
            const target = cmd.target;
            const card = currentView.self.hand.find(
              (c) => c.instanceId === cmd.instanceId,
            );
            const kind = card?.battlecryEffectKind;
            if (kind) {
              targetedPlays++;
              const targetsSelf =
                target.kind === "hero"
                  ? target.playerId === "ai"
                  : currentView.self.board.some(
                      (m) => m.instanceId === target.instanceId,
                    );
              const isHarmful = HARMFUL_EFFECTS.has(kind);
              const isOwnGoal = isHarmful ? targetsSelf : !targetsSelf;
              const isRefreeze =
                kind === "freeze" &&
                target.kind === "minion" &&
                currentView.opponent.board.some(
                  (m) => m.instanceId === target.instanceId && m.frozen,
                );
              if (isOwnGoal || isRefreeze) {
                totalOwnGoals++;
                matchesWithOwnGoal.add(seed);
                const label = isRefreeze
                  ? "freeze on already-frozen enemy creature"
                  : `${kind} on ${targetsSelf ? "own" : "player"} ${target.kind}`;
                breakdown[label] = (breakdown[label] ?? 0) + 1;
              }
            }
          }

          const applied = applyCommand(state, cmd, ctx);
          expect(applied.ok).toBe(true);
          if (!applied.ok) break;
          state = applied.state;
        }
        expect(state.phase).toBe("gameOver");
      }

      summary[level] = {
        matches: MATCHES_PER_DIFFICULTY,
        targetedPlays,
        matchesWithOwnGoal: matchesWithOwnGoal.size,
        breakdown,
      };
    }

    expect(totalOwnGoals, JSON.stringify(summary, null, 2)).toBe(0);
  });
});
