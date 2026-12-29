import { getEffectiveStats } from "./effects/auras";
import {
  battlecryChosenTargetScope,
  type ChosenTargetScope,
} from "./effects/selectors";
import { legalCommands } from "./engine";
import { checkAttack, getLegalAttackTargets } from "./rules/predicates";
import type { CardType, EngineContext, Keyword } from "./types/cards";
import type { EffectPrimitiveKind } from "./types/effects";
import type {
  CardInstance,
  MatchState,
  Phase,
  PlayerId,
  PlayerState,
} from "./types/state";

/**
 * The hidden-information projection of `MatchState` for one player. Built
 * fresh from `state` on every read (never cached/stored) so it can never go
 * stale relative to the authoritative state.
 *
 * NEVER present anywhere in this file's output: `seed`, `rngCursor`, the
 * opponent's hand contents, or deck order/contents (only `deckCount`). See
 * `__tests__/view.test.ts` for the property test asserting this by
 * `Object.keys` deep-walk.
 *
 * DEVIATION FROM THE PLAN'S ABBREVIATED SIGNATURE: the plan writes
 * `view(state, playerId) -> PlayerView`, but `MinionView`'s effective stats
 * (`getEffectiveStats`) and `CardInstanceView.canPlay`/`requiresTarget`
 * (`legalCommands`, `requiresChosenTarget`) both need the `ContentRegistry`
 * to resolve card definitions (mana cost, effect bindings, aura sources) —
 * there is no way to compute either without it. `view()` therefore takes a
 * third `ctx: EngineContext` parameter, the same context every other
 * ctx-needing engine entry point (`applyCommand`, `legalCommands`,
 * `getEffectiveStats`) already requires. Same pattern as `CardInstance`'s
 * own doc comment in `types/state.ts` justifying fields the plan's
 * shorthand omitted but implementation requires.
 */

export interface CardInstanceView {
  instanceId: string;
  definitionId: string;
  /** True iff at least one legal `PlayCard` command exists for this
   * instance right now (untargeted, or with some currently-valid target) —
   * derived from the exact same `legalCommands` the server itself would
   * accept, not a re-implementation of mana/board-cap/target rules. */
  canPlay: boolean;
  /** True iff this card's `battlecry` binding(s) contain a `chosen`
   * selector, i.e. playing it requires a client-supplied `target`. Lets a
   * client (or `isLegalFromView`) distinguish "not playable at all" from
   * "playable, but you must pick a target first" without needing its own
   * copy of the content registry's effect bindings. */
  requiresTarget: boolean;
  /** Which target kinds (`"any"`, `"minion"`, or `"hero"`) this card's
   * chosen battlecry target accepts, derived from
   * `battlecryChosenTargetScope(def.effects)`. Present iff `requiresTarget`
   * is `true`; lets `isLegalFromView`, `@gom/ai`, and clients agree with
   * `checkPlayCard` without needing `ContentRegistry` access. */
  targetScope?: ChosenTargetScope;
  /** NOT in the plan's abbreviated field list, added in stage 4 for
   * `packages/ai`. Neither field is hidden information: a card's mana cost
   * and type are printed on the card itself, exactly as visible to a real
   * player holding it as `canPlay`/`requiresTarget` already are (see their
   * doc comments above) — a client renders these on the card face today
   * from its own local copy of the content registry; exposing them here
   * lets a `PlayerView`-only consumer (a policy in `packages/ai`, or any
   * future thin client) reason about "which of my playable cards is the
   * most expensive" without needing that registry at all. */
  manaCost: number;
  type: CardType;
  /** NOT in the plan's abbreviated field list, added in stage 4. The
   * primitive `kind` of this card's first `battlecry` effect binding (the
   * one thing that resolves the moment this card is played), if it has
   * one — `undefined` for a card with no battlecry binding at all. Exposes
   * only the primitive's discriminant, never its selector/amount/target
   * detail: enough for `packages/ai` to tell "this card deals damage" from
   * "this card heals" from "this card buffs" (again, all things a real
   * player already knows just by reading the card), without leaking any
   * evaluation-order or targeting internals a client has no business
   * depending on. */
  battlecryEffectKind?: EffectPrimitiveKind;
}

export interface MinionView {
  instanceId: string;
  definitionId: string;
  ownerId: PlayerId;
  /** Effective (base + permanent buffs + live auras) attack. */
  attack: number;
  /** Effective current health (effective max health - damage taken). */
  health: number;
  /** Effective max health. */
  maxHealth: number;
  keywords: Keyword[];
  /** True iff this instance's OWNER could legally issue an `Attack` command
   * with it right now (reuses `rules/predicates.ts::checkAttack` +
   * `getLegalAttackTargets` against the real `state`, not a re-derivation).
   * Computed the same way regardless of which side of the view this minion
   * is on: for the opponent's minions on your turn this is always `false`
   * (`NOT_YOUR_TURN`), which is correct and reveals nothing hidden (whose
   * turn it is, and every input `checkAttack` reads, is public). */
  canAttack: boolean;
  attacksRemaining: number;
  divineShieldActive: boolean;
  frozen: boolean;
  silenced: boolean;
}

export interface ArtifactView {
  instanceId: string;
  definitionId: string;
  durabilityRemaining: number | null;
}

export interface GraveyardCardView {
  instanceId: string;
  definitionId: string;
}

export interface SelfView {
  heroHealth: number;
  heroArmor: number;
  mana: number;
  maxMana: number;
  hand: CardInstanceView[];
  board: MinionView[];
  graveyard: GraveyardCardView[];
  artifact: ArtifactView | null;
  deckCount: number;
  fatigueCounter: number;
  /** NOT in the plan's abbreviated field list. Needed so `isLegalFromView`
   * can decide `ALREADY_MULLIGANED` for your own `Mulligan` command without
   * a `MatchState` — not hidden info (a player always knows their own
   * mulligan status), so exposing it leaks nothing. Self-only: deciding the
   * legality of anyone else's `Mulligan` command is out of scope for
   * `isLegalFromView` regardless (see that file's doc comment). */
  hasMulliganed: boolean;
}

export interface OpponentView {
  /** NOT in the plan's abbreviated field list. Player identities are
   * public in a two-player match; without this there would be no way to
   * construct a `TargetRef{kind:"hero", playerId}` naming the opponent, or
   * for `isLegalFromView` to build `getOpponentId`-shaped lookups. Same
   * "necessary, neither optional" justification as `CardInstance.ownerId`
   * in `types/state.ts`. */
  id: PlayerId;
  heroHealth: number;
  heroArmor: number;
  mana: number;
  maxMana: number;
  handCount: number;
  board: MinionView[];
  graveyard: GraveyardCardView[];
  artifact: ArtifactView | null;
  deckCount: number;
  fatigueCounter: number;
}

export interface PlayerView {
  matchId: string;
  contentVersion: string;
  phase: Phase;
  turnNumber: number;
  activePlayerId: PlayerId;
  you: PlayerId;
  winnerId: PlayerId | null;
  self: SelfView;
  opponent: OpponentView;
}

function computeCanAttack(
  state: MatchState,
  ctx: EngineContext,
  ownerId: PlayerId,
  instanceId: string,
): boolean {
  if (state.phase !== "main" || state.activePlayerId !== ownerId) {
    return false;
  }
  for (const target of getLegalAttackTargets(state, ownerId, ctx)) {
    if (checkAttack(state, ownerId, instanceId, target, ctx).legal) {
      return true;
    }
  }
  return false;
}

function buildMinionView(
  state: MatchState,
  ctx: EngineContext,
  card: CardInstance,
): MinionView {
  const stats = getEffectiveStats(state, card.instanceId, ctx);
  return {
    instanceId: card.instanceId,
    definitionId: card.definitionId,
    ownerId: card.ownerId,
    attack: stats.attack,
    health: stats.health,
    maxHealth: stats.maxHealth,
    // Copy, not the live reference: `card.keywords` is the actual array
    // stored in `MatchState` — handing it out as-is would let a caller
    // mutate authoritative state through the view (see
    // `__tests__/view.test.ts`'s "mutating the view does not change the
    // state" test).
    keywords: [...card.keywords],
    canAttack: computeCanAttack(state, ctx, card.ownerId, card.instanceId),
    attacksRemaining: card.attacksRemaining,
    divineShieldActive: card.divineShieldActive,
    frozen: card.frozen,
    silenced: card.silenced,
  };
}

function buildArtifactView(artifact: CardInstance | null): ArtifactView | null {
  if (!artifact) return null;
  return {
    instanceId: artifact.instanceId,
    definitionId: artifact.definitionId,
    durabilityRemaining: artifact.durabilityRemaining,
  };
}

function buildGraveyardView(cards: CardInstance[]): GraveyardCardView[] {
  return cards.map((c) => ({
    instanceId: c.instanceId,
    definitionId: c.definitionId,
  }));
}

function cardChosenTargetScope(
  ctx: EngineContext,
  definitionId: string,
): ChosenTargetScope | null {
  const def = ctx.content.get(definitionId);
  if (!def) return null;
  return battlecryChosenTargetScope(def.effects);
}

/** The primitive `kind` of `definitionId`'s first `battlecry` binding, if
 * any — see `CardInstanceView.battlecryEffectKind`'s doc comment. A
 * `sequence` unwraps to its own first member's kind (recursively) so a
 * multi-step battlecry still yields a single, meaningful discriminant
 * rather than the uninformative literal `"sequence"`. */
function firstBattlecryEffectKind(
  ctx: EngineContext,
  definitionId: string,
): EffectPrimitiveKind | undefined {
  const def = ctx.content.get(definitionId);
  if (!def) return undefined;
  const binding = def.effects.find((b) => b.trigger.kind === "battlecry");
  if (!binding) return undefined;
  let effect = binding.effect;
  while (effect.kind === "sequence") {
    const first = effect.effects[0];
    if (!first) return undefined;
    effect = first;
  }
  return effect.kind;
}

function buildHandView(
  ctx: EngineContext,
  hand: CardInstance[],
  playableInstanceIds: Set<string>,
): CardInstanceView[] {
  return hand.map((c) => {
    const def = ctx.content.get(c.definitionId);
    const targetScope = cardChosenTargetScope(ctx, c.definitionId);
    return {
      instanceId: c.instanceId,
      definitionId: c.definitionId,
      canPlay: playableInstanceIds.has(c.instanceId),
      requiresTarget: targetScope !== null,
      ...(targetScope !== null ? { targetScope } : {}),
      manaCost: def?.manaCost ?? 0,
      type: def?.type ?? "Creature",
      battlecryEffectKind: firstBattlecryEffectKind(ctx, c.definitionId),
    };
  });
}

function buildSelfView(
  state: MatchState,
  ctx: EngineContext,
  player: PlayerState,
  playableInstanceIds: Set<string>,
): SelfView {
  return {
    heroHealth: player.heroHealth,
    heroArmor: player.heroArmor,
    mana: player.mana,
    maxMana: player.maxMana,
    hand: buildHandView(ctx, player.zones.hand, playableInstanceIds),
    board: player.zones.board.map((c) => buildMinionView(state, ctx, c)),
    graveyard: buildGraveyardView(player.zones.graveyard),
    artifact: buildArtifactView(player.artifact),
    deckCount: player.zones.deck.length,
    fatigueCounter: player.fatigueCounter,
    hasMulliganed: player.hasMulliganed,
  };
}

function buildOpponentView(
  state: MatchState,
  ctx: EngineContext,
  opponentId: PlayerId,
  player: PlayerState,
): OpponentView {
  return {
    id: opponentId,
    heroHealth: player.heroHealth,
    heroArmor: player.heroArmor,
    mana: player.mana,
    maxMana: player.maxMana,
    handCount: player.zones.hand.length,
    board: player.zones.board.map((c) => buildMinionView(state, ctx, c)),
    graveyard: buildGraveyardView(player.zones.graveyard),
    artifact: buildArtifactView(player.artifact),
    deckCount: player.zones.deck.length,
    fatigueCounter: player.fatigueCounter,
  };
}

export function view(
  state: MatchState,
  forPlayerId: PlayerId,
  ctx: EngineContext,
): PlayerView {
  const self = state.players[forPlayerId];
  if (!self) {
    throw new Error(`view: unknown player "${forPlayerId}"`);
  }
  const opponentId = Object.keys(state.players).find(
    (id) => id !== forPlayerId,
  );
  if (!opponentId) {
    throw new Error(`view: no opponent found for "${forPlayerId}"`);
  }
  const opponent = state.players[opponentId]!;

  // Computed once, from the real `legalCommands`, and sliced per hand card
  // below — guarantees `canPlay` can never disagree with what `applyCommand`
  // would actually accept.
  const legal = legalCommands(state, forPlayerId, ctx);
  const playableInstanceIds = new Set(
    legal
      .filter((c) => c.type === "PlayCard")
      .map((c) => (c as { instanceId: string }).instanceId),
  );

  return {
    matchId: state.matchId,
    contentVersion: state.contentVersion,
    phase: state.phase,
    turnNumber: state.turnNumber,
    activePlayerId: state.activePlayerId,
    you: forPlayerId,
    winnerId: state.winnerId,
    self: buildSelfView(state, ctx, self, playableInstanceIds),
    opponent: buildOpponentView(state, ctx, opponentId, opponent),
  };
}
