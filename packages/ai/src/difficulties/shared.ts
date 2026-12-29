import type {
  AttackCommand,
  Command,
  MinionView,
  PlayCardCommand,
  PlayerView,
  Rng,
} from "@gom/engine";

/**
 * Shared helpers every difficulty in this directory builds on. None of this
 * decides face-vs-trade ratios, skip chances, or play order — that's each
 * difficulty file's own job (`easy.ts`/`normal.ts`/`hard.ts`) — this module
 * only groups `buildCandidates`' flat `Command[]` into the shapes those
 * decisions need, and implements the ONE spell/artifact targeting policy
 * the plan specifies as shared across all three difficulties ("damage
 * spells at the biggest enemy minion or face when lethal-relevant, buffs on
 * own strongest minion, heals on the hero when below half, artifacts
 * whenever affordable").
 */

export interface GroupedCandidates {
  mulligan: Command[];
  concede: Command[];
  endTurn: Command[];
  /** PlayCard variants, still flat (one entry per instanceId+target combo —
   * see `playCardVariantsByInstance`). */
  playCard: PlayCardCommand[];
  attack: AttackCommand[];
}

export function groupCandidates(candidates: Command[]): GroupedCandidates {
  const grouped: GroupedCandidates = {
    mulligan: [],
    concede: [],
    endTurn: [],
    playCard: [],
    attack: [],
  };
  for (const command of candidates) {
    switch (command.type) {
      case "Mulligan":
        grouped.mulligan.push(command);
        break;
      case "Concede":
        grouped.concede.push(command);
        break;
      case "EndTurn":
        grouped.endTurn.push(command);
        break;
      case "PlayCard":
        grouped.playCard.push(command);
        break;
      case "Attack":
        grouped.attack.push(command);
        break;
      case "Timeout":
      case "Abort":
        // Server-only (`@gom/engine`'s `types/commands.ts`): never
        // produced by `legalCommands()`/`playCardVariants()`, which is
        // the only source of `candidates` this function ever receives —
        // an AI policy has no path that could construct one. Kept as an
        // explicit throw (not folded into `default`) so this switch stays
        // exhaustive if the engine's `Command` union grows again.
        throw new Error(
          `groupCandidates: unexpected server-only command "${command.type}"`,
        );
      default: {
        const exhaustive: never = command;
        return exhaustive;
      }
    }
  }
  return grouped;
}

/** `playCard`, grouped by `instanceId` — one card can appear as several
 * variants (one per legal `chosen` target) when `requiresTarget` is true. */
export function playCardVariantsByInstance(
  playCard: PlayCardCommand[],
): Map<string, PlayCardCommand[]> {
  const map = new Map<string, PlayCardCommand[]>();
  for (const command of playCard) {
    const list = map.get(command.instanceId);
    if (list) list.push(command);
    else map.set(command.instanceId, [command]);
  }
  return map;
}

/** `attack`, grouped by `attackerInstanceId` — one minion can appear as
 * several variants (one per legal target, Taunt-filtered already by
 * `buildCandidates`' `isLegalFromView` gate). */
export function attackVariantsByAttacker(
  attack: AttackCommand[],
): Map<string, AttackCommand[]> {
  const map = new Map<string, AttackCommand[]>();
  for (const command of attack) {
    const list = map.get(command.attackerInstanceId);
    if (list) list.push(command);
    else map.set(command.attackerInstanceId, [command]);
  }
  return map;
}

export function handCard(view: PlayerView, instanceId: string) {
  return view.self.hand.find((c) => c.instanceId === instanceId);
}

export function minionView(
  board: MinionView[],
  instanceId: string,
): MinionView | undefined {
  return board.find((m) => m.instanceId === instanceId);
}

/** No `PlayerView` field carries a hero's maximum health (only its current
 * `heroHealth`/`heroArmor` — see `view.ts`), and the ruleset that defines it
 * (`DEFAULT_RULESET.startingHealth`) is deliberately not part of a view
 * either (a client/AI reasons over public match state, not ruleset
 * internals). Every ruleset this AI is expected to play under in stage 4
 * (the engine's own `DEFAULT_RULESET` and `sim/aiVsAi.ts`'s sampled decks)
 * uses 30, so "below half" is evaluated against that literal, documented
 * assumption rather than plumbing the ruleset through `AIPolicy`'s
 * intentionally minimal signature. */
export const ASSUMED_MAX_HERO_HEALTH = 30;

export function isHeroBelowHalfHealth(heroHealth: number): boolean {
  return heroHealth < ASSUMED_MAX_HERO_HEALTH / 2;
}

/** A hero health this low makes "just go face" the right call for a damage
 * spell regardless of board state — the "lethal-relevant" half of "damage
 * spells at the biggest enemy minion or face when lethal-relevant". Chosen
 * as a fixed, documented threshold (not the spell's actual damage amount,
 * which `PlayerView` deliberately doesn't expose — see
 * `CardInstanceView.battlecryEffectKind`'s doc comment in `view.ts`): a
 * face-lethal read only ever needs to be "close enough to finish", not
 * exact, for a heuristic opponent. */
const LETHAL_RELEVANT_HERO_HEALTH = 10;

function pickHighestAttack(
  variants: PlayCardCommand[],
  board: MinionView[],
): PlayCardCommand | undefined {
  let best: { command: PlayCardCommand; attack: number } | undefined;
  for (const command of variants) {
    if (command.target?.kind !== "minion") continue;
    const minion = minionView(board, command.target.instanceId);
    if (!minion) continue;
    if (!best || minion.attack > best.attack) {
      best = { command, attack: minion.attack };
    }
  }
  return best?.command;
}

function pickLowestHealth(
  variants: PlayCardCommand[],
  board: MinionView[],
): PlayCardCommand | undefined {
  let best: { command: PlayCardCommand; health: number } | undefined;
  for (const command of variants) {
    if (command.target?.kind !== "minion") continue;
    const minion = minionView(board, command.target.instanceId);
    if (!minion) continue;
    if (!best || minion.health < best.health) {
      best = { command, health: minion.health };
    }
  }
  return best?.command;
}

function findFaceTarget(
  variants: PlayCardCommand[],
  heroId: string,
): PlayCardCommand | undefined {
  return variants.find(
    (c) => c.target?.kind === "hero" && c.target.playerId === heroId,
  );
}

/**
 * Picks the target variant for a targeted spell/creature-battlecry/artifact
 * play, or returns `undefined` when no sensible target exists (so callers
 * leave the card in hand and move on to the next card instead of harming
 * their own board or helping the opponent):
 *   - untargeted plays (no `target` on the command) always pass through;
 *   - `dealDamage` -> biggest enemy minion, or enemy hero when the opponent
 *     is at lethal-relevant health or has no board; never own side;
 *   - `destroy` / `silence` -> biggest enemy minion; never own side;
 *   - `freeze` -> biggest unfrozen enemy minion (already-frozen creatures
 *     are not sensible targets); never own side;
 *   - `buff` / `grantKeyword` -> own strongest minion; never opponent;
 *   - `heal` -> own hero when below half health, otherwise weakest-health
 *     own minion, else own hero; never opponent.
 */
export function pickSpellOrBattlecryTarget(
  view: PlayerView,
  card: { battlecryEffectKind?: string },
  variants: PlayCardCommand[],
): PlayCardCommand | undefined {
  if (variants.length === 0) return undefined;
  const untargeted = variants.find((c) => c.target === undefined);
  if (untargeted) return untargeted;

  switch (card.battlecryEffectKind) {
    case "dealDamage": {
      const lethalRelevant =
        view.opponent.board.length === 0 ||
        view.opponent.heroHealth <= LETHAL_RELEVANT_HERO_HEALTH;
      if (lethalRelevant) {
        return (
          findFaceTarget(variants, view.opponent.id) ??
          pickHighestAttack(variants, view.opponent.board)
        );
      }
      return (
        pickHighestAttack(variants, view.opponent.board) ??
        findFaceTarget(variants, view.opponent.id)
      );
    }
    case "buff":
    case "grantKeyword": {
      return pickHighestAttack(variants, view.self.board);
    }
    case "freeze": {
      const unfrozenEnemies = view.opponent.board.filter((m) => !m.frozen);
      return pickHighestAttack(variants, unfrozenEnemies);
    }
    case "destroy":
    case "silence": {
      return pickHighestAttack(variants, view.opponent.board);
    }
    case "heal": {
      if (isHeroBelowHalfHealth(view.self.heroHealth)) {
        const ownHero = findFaceTarget(variants, view.you);
        if (ownHero) return ownHero;
      }
      return (
        pickLowestHealth(variants, view.self.board) ??
        findFaceTarget(variants, view.you)
      );
    }
    default:
      return undefined;
  }
}

/**
 * Shared "expensive-first" play choice for normal and hard difficulty:
 * among currently-playable hand cards that have a sensible target (or need
 * no target), picks the single highest-`manaCost` one (ties keep hand
 * order, mirroring the reference AI's stable `.sort((a,b) => b.mana -
 * a.mana)`). Cards with no sensible target are left in hand and skipped so
 * cheaper playable cards still get played and turns always end. Returns
 * `undefined` when nothing has a sensible play, so callers fall through to
 * attacking / EndTurn.
 */
export function chooseMostExpensivePlayCard(
  view: PlayerView,
  playCard: PlayCardCommand[],
): PlayCardCommand | undefined {
  const byInstance = playCardVariantsByInstance(playCard);
  let bestCommand: PlayCardCommand | undefined;
  let bestCost = -1;
  for (const [instanceId, variants] of byInstance.entries()) {
    const card = handCard(view, instanceId);
    if (!card) continue;
    if (card.manaCost <= bestCost) continue;
    const chosen = pickSpellOrBattlecryTarget(view, card, variants);
    if (!chosen) continue;
    bestCost = card.manaCost;
    bestCommand = chosen;
  }
  return bestCommand;
}

/** `Attack`'s face-vs-trade coin flip, shared plumbing for every
 * difficulty's own ratio: `faceChance` is the probability of returning the
 * face variant when both a face and at least one trade variant exist. When
 * the opponent has no board minions there is no trade variant to choose
 * from in the first place — `buildCandidates` never produced one — so this
 * always returns the (only) face variant regardless of `faceChance`. */
export function pickFaceOrRandomTrade(
  variants: AttackCommand[],
  opponentHeroId: string,
  faceChance: number,
  rng: Rng,
): AttackCommand {
  const face = variants.find(
    (c) => c.target.kind === "hero" && c.target.playerId === opponentHeroId,
  );
  const trades = variants.filter((c) => c.target.kind === "minion");

  if (!face) return trades[rng.nextInt(trades.length)]!;
  if (trades.length === 0) return face;
  return rng.next() < faceChance ? face : trades[rng.nextInt(trades.length)]!;
}

/** For hard difficulty: among `trades`, the highest-`attack` target this
 * `attackerAttack` can kill outright (`minion.health <= attackerAttack`),
 * if any. */
export function pickBestKillableTrade(
  variants: AttackCommand[],
  board: MinionView[],
  attackerAttack: number,
): AttackCommand | undefined {
  let best: { command: AttackCommand; attack: number } | undefined;
  for (const command of variants) {
    if (command.target.kind !== "minion") continue;
    const minion = minionView(board, command.target.instanceId);
    if (!minion) continue;
    if (minion.health > attackerAttack) continue;
    if (!best || minion.attack > best.attack) {
      best = { command, attack: minion.attack };
    }
  }
  return best?.command;
}

/** For hard difficulty's non-lethal fallback: trades into the single
 * highest-attack enemy minion (mirrors the reference AI's
 * `playerField.sort((a,b) => b.attack - a.attack)[0]`). */
export function pickHighestAttackTrade(
  variants: AttackCommand[],
  board: MinionView[],
): AttackCommand | undefined {
  let best: { command: AttackCommand; attack: number } | undefined;
  for (const command of variants) {
    if (command.target.kind !== "minion") continue;
    const minion = minionView(board, command.target.instanceId);
    if (!minion) continue;
    if (!best || minion.attack > best.attack) {
      best = { command, attack: minion.attack };
    }
  }
  return best?.command;
}
