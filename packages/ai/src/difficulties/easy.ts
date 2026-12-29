import type { AIPolicy } from "../policy";
import {
  attackVariantsByAttacker,
  groupCandidates,
  handCard,
  pickFaceOrRandomTrade,
  pickSpellOrBattlecryTarget,
  playCardVariantsByInstance,
} from "./shared";
import type { Command, PlayCardCommand, PlayerView, Rng } from "@gom/engine";

/**
 * Easy ("Rookie") — ports `apps/web/lib/aiOpponent.ts::getEasyAIActions`:
 * random play order, a 30% chance to skip each affordable card, and a
 * 90/10 face-vs-trade split when attacking.
 */
const SKIP_CHANCE = 0.3;
const FACE_CHANCE = 0.9;

export function createEasyPolicy(): AIPolicy {
  // Per-instance the reference AI's "30% chance to skip playing this card"
  // is a ONE-TIME roll per card per turn (its whole action list is computed
  // once, then executed). `AIPolicy` is asked once per COMMAND instead, so
  // a skip decision has to be remembered for the rest of this turn (else a
  // "skipped" card would just get re-rolled — and eventually played anyway
  // — on the very next call). This closure-local state is scoped to the
  // single `AIPolicy` instance `getPolicy("easy")` returns for one seat;
  // `turnKey` resets it the moment turn ownership changes.
  let turnKey: string | null = null;
  let skippedThisTurn = new Set<string>();

  return (view, candidates, rng) => {
    const key = `${view.you}:${view.turnNumber}`;
    if (key !== turnKey) {
      turnKey = key;
      skippedThisTurn = new Set();
    }

    const groups = groupCandidates(candidates);

    const playChoice = chooseRandomPlayCardWithSkip(
      view,
      groups.playCard,
      rng,
      skippedThisTurn,
    );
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

function chooseRandomPlayCardWithSkip(
  view: PlayerView,
  playCard: PlayCardCommand[],
  rng: Rng,
  skippedThisTurn: Set<string>,
): Command | undefined {
  const byInstance = playCardVariantsByInstance(playCard);
  const remaining: { instanceId: string; command: PlayCardCommand }[] = [];
  for (const [instanceId, variants] of byInstance.entries()) {
    if (skippedThisTurn.has(instanceId)) continue;
    const card = handCard(view, instanceId);
    if (!card) continue;
    const command = pickSpellOrBattlecryTarget(view, card, variants);
    if (!command) continue;
    remaining.push({ instanceId, command });
  }

  while (remaining.length > 0) {
    const index = rng.nextInt(remaining.length);
    const pick = remaining[index]!;
    if (rng.next() < SKIP_CHANCE) {
      skippedThisTurn.add(pick.instanceId);
      remaining.splice(index, 1);
      continue;
    }
    return pick.command;
  }
  return undefined;
}
