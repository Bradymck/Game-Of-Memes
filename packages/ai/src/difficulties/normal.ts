import type { AIPolicy } from "../policy";
import {
  attackVariantsByAttacker,
  chooseMostExpensivePlayCard,
  groupCandidates,
  pickFaceOrRandomTrade,
} from "./shared";

/**
 * Normal — ports `apps/web/lib/aiOpponent.ts::getNormalAIActions`:
 * expensive-cards-first play order, no skip chance, and a 70/30
 * face-vs-trade split (random trade target) when attacking.
 */
const FACE_CHANCE = 0.7;

export function createNormalPolicy(): AIPolicy {
  return (view, candidates, rng) => {
    const groups = groupCandidates(candidates);

    const playChoice = chooseMostExpensivePlayCard(view, groups.playCard);
    if (playChoice) return playChoice;

    if (groups.attack.length > 0) {
      const byAttacker = attackVariantsByAttacker(groups.attack);
      const variants = byAttacker.values().next().value!;
      return pickFaceOrRandomTrade(
        variants,
        view.opponent.id,
        FACE_CHANCE,
        rng,
      );
    }

    if (groups.endTurn.length > 0) return groups.endTurn[0]!;
    if (groups.mulligan.length > 0) return groups.mulligan[0]!;
    return candidates[0]!;
  };
}
