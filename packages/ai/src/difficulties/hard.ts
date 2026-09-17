import type { AttackCommand, PlayerView, Rng } from "@gom/engine";
import type { AIPolicy } from "../policy";
import {
  attackVariantsByAttacker,
  chooseMostExpensivePlayCard,
  groupCandidates,
  minionView,
  pickBestKillableTrade,
  pickHighestAttackTrade,
} from "./shared";

/**
 * Hard ("Mastermind") — ports `apps/web/lib/aiOpponent.ts::getHardAIActions`:
 * expensive-cards-first play order (same as normal), then smart attacking —
 * kill the highest-attack enemy minion this attacker can outright kill, if
 * any; otherwise a 50/50 face-vs-trade split where the trade always targets
 * the single highest-attack enemy minion (never random, unlike easy/normal).
 */
const NON_LETHAL_FACE_CHANCE = 0.5;

export function createHardPolicy(): AIPolicy {
  return (view, candidates, rng) => {
    const groups = groupCandidates(candidates);

    const playChoice = chooseMostExpensivePlayCard(view, groups.playCard);
    if (playChoice) return playChoice;

    if (groups.attack.length > 0) {
      const byAttacker = attackVariantsByAttacker(groups.attack);
      const [attackerInstanceId, variants] = byAttacker.entries().next().value!;
      return chooseSmartAttack(view, attackerInstanceId, variants, rng);
    }

    if (groups.endTurn.length > 0) return groups.endTurn[0]!;
    if (groups.mulligan.length > 0) return groups.mulligan[0]!;
    return candidates[0]!;
  };
}

function chooseSmartAttack(
  view: PlayerView,
  attackerInstanceId: string,
  variants: AttackCommand[],
  rng: Rng,
): AttackCommand {
  const attacker = minionView(view.self.board, attackerInstanceId);
  const attackerAttack = attacker?.attack ?? 0;

  const killable = pickBestKillableTrade(
    variants,
    view.opponent.board,
    attackerAttack,
  );
  if (killable) return killable;

  const face = variants.find(
    (c) => c.target.kind === "hero" && c.target.playerId === view.opponent.id,
  );
  const bestTrade = pickHighestAttackTrade(variants, view.opponent.board);

  if (!face) return bestTrade ?? variants[0]!;
  if (!bestTrade) return face;
  return rng.next() < NON_LETHAL_FACE_CHANCE ? face : bestTrade;
}
