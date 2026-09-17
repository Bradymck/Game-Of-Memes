import type { Rng } from "../rng";
import { createRng } from "../rng";
import { applyDamageToHero, applyDamageToMinion } from "../rules/combat";
import { checkHeroDeaths, sweepDeaths } from "../rules/deaths";
import { drawOne } from "../rules/draw";
import { updatePlayer } from "../rules/zones";
import type { EngineContext } from "../types/cards";
import type { EffectPrimitive, QueuedEffect } from "../types/effects";
import type { MatchEvent } from "../types/events";
import type { CardInstance, MatchState, PlayerId } from "../types/state";
import { getEffectiveMaxHealth } from "./auras";
import {
  grantKeyword,
  hasKeyword,
  silenceCard,
  summonEntryAttackState,
} from "./keywords";
import type { SelectorContext } from "./selectors";
import { resolveSelector } from "./selectors";

function otherPlayerIdOrSelf(state: MatchState, playerId: PlayerId): PlayerId {
  return Object.keys(state.players).find((id) => id !== playerId) ?? playerId;
}

function applyPrimitive(
  state: MatchState,
  item: QueuedEffect,
  ctx: EngineContext,
  rng: Rng,
): { state: MatchState; events: MatchEvent[] } {
  const { effect, controllerId, sourceInstanceId, chosenTarget } = item;
  const selectorContext: SelectorContext = {
    controllerId,
    sourceInstanceId,
    chosenTarget,
  };

  switch (effect.kind) {
    case "dealDamage": {
      const targets = resolveSelector(
        state,
        effect.selector,
        selectorContext,
        rng,
      );
      let s = state;
      const events: MatchEvent[] = [];
      for (const target of targets) {
        if (target.kind === "hero") {
          const r = applyDamageToHero(s, target.playerId, effect.amount);
          s = r.state;
          events.push(...r.events);
        } else {
          const r = applyDamageToMinion(
            s,
            target.ownerId,
            target.instanceId,
            effect.amount,
          );
          s = r.state;
          events.push(...r.events);
        }
      }
      return { state: s, events };
    }

    case "heal": {
      const targets = resolveSelector(
        state,
        effect.selector,
        selectorContext,
        rng,
      );
      let s = state;
      const events: MatchEvent[] = [];
      for (const target of targets) {
        if (target.kind === "hero") {
          const player = s.players[target.playerId]!;
          const healed = Math.min(
            effect.amount,
            s.ruleset.startingHealth - player.heroHealth,
          );
          if (healed <= 0) continue;
          s = updatePlayer(s, target.playerId, (p) => ({
            ...p,
            heroHealth: p.heroHealth + healed,
          }));
          events.push({
            type: "HealApplied",
            targetInstanceId: null,
            targetPlayerId: target.playerId,
            amount: healed,
          });
        } else {
          const player = s.players[target.ownerId]!;
          const card = player.zones.board.find(
            (c) => c.instanceId === target.instanceId,
          );
          if (!card) continue;
          const healed = Math.min(effect.amount, card.damageTaken);
          if (healed <= 0) continue;
          s = updatePlayer(s, target.ownerId, (p) => ({
            ...p,
            zones: {
              ...p.zones,
              board: p.zones.board.map((c) =>
                c.instanceId === target.instanceId
                  ? { ...c, damageTaken: c.damageTaken - healed }
                  : c,
              ),
            },
          }));
          events.push({
            type: "HealApplied",
            targetInstanceId: target.instanceId,
            targetPlayerId: null,
            amount: healed,
          });
        }
      }
      return { state: s, events };
    }

    case "buff": {
      const targets = resolveSelector(
        state,
        effect.selector,
        selectorContext,
        rng,
      );
      let s = state;
      const events: MatchEvent[] = [];
      for (const target of targets) {
        if (target.kind !== "minion") continue;
        s = updatePlayer(s, target.ownerId, (p) => ({
          ...p,
          zones: {
            ...p.zones,
            board: p.zones.board.map((c) =>
              c.instanceId === target.instanceId
                ? {
                    ...c,
                    permanentAttackBuff: c.permanentAttackBuff + effect.attack,
                    permanentHealthBuff: c.permanentHealthBuff + effect.health,
                  }
                : c,
            ),
          },
        }));
        events.push({
          type: "BuffApplied",
          instanceId: target.instanceId,
          attackDelta: effect.attack,
          healthDelta: effect.health,
        });
      }
      return { state: s, events };
    }

    case "destroy": {
      // Bypasses Divine Shield on purpose: "destroy" ends a minion outright
      // rather than dealing damage to it. Directly forces effective health
      // to 0; the sweep that follows every primitive turns that into an
      // actual death + MinionDied event.
      const targets = resolveSelector(
        state,
        effect.selector,
        selectorContext,
        rng,
      );
      let s = state;
      for (const target of targets) {
        if (target.kind !== "minion") continue;
        const maxHealth = getEffectiveMaxHealth(s, target.instanceId, ctx);
        s = updatePlayer(s, target.ownerId, (p) => ({
          ...p,
          zones: {
            ...p.zones,
            board: p.zones.board.map((c) =>
              c.instanceId === target.instanceId
                ? { ...c, damageTaken: Math.max(c.damageTaken, maxHealth) }
                : c,
            ),
          },
        }));
      }
      return { state: s, events: [] };
    }

    case "silence": {
      const targets = resolveSelector(
        state,
        effect.selector,
        selectorContext,
        rng,
      );
      let s = state;
      const events: MatchEvent[] = [];
      for (const target of targets) {
        if (target.kind !== "minion") continue;
        s = updatePlayer(s, target.ownerId, (p) => ({
          ...p,
          zones: {
            ...p.zones,
            board: p.zones.board.map((c) =>
              c.instanceId === target.instanceId ? silenceCard(c) : c,
            ),
          },
        }));
        events.push({ type: "Silenced", instanceId: target.instanceId });
      }
      return { state: s, events };
    }

    case "freeze": {
      const targets = resolveSelector(
        state,
        effect.selector,
        selectorContext,
        rng,
      );
      let s = state;
      const events: MatchEvent[] = [];
      for (const target of targets) {
        if (target.kind !== "minion") continue;
        s = updatePlayer(s, target.ownerId, (p) => ({
          ...p,
          zones: {
            ...p.zones,
            board: p.zones.board.map((c) =>
              c.instanceId === target.instanceId
                ? { ...c, frozen: true, frozenOnTurn: s.turnNumber }
                : c,
            ),
          },
        }));
        events.push({ type: "Frozen", instanceId: target.instanceId });
      }
      return { state: s, events };
    }

    case "grantKeyword": {
      const targets = resolveSelector(
        state,
        effect.selector,
        selectorContext,
        rng,
      );
      let s = state;
      const events: MatchEvent[] = [];
      for (const target of targets) {
        if (target.kind !== "minion") continue;
        const card = s.players[target.ownerId]!.zones.board.find(
          (c) => c.instanceId === target.instanceId,
        );
        if (!card || hasKeyword(card, effect.keyword)) continue;
        s = updatePlayer(s, target.ownerId, (p) => ({
          ...p,
          zones: {
            ...p.zones,
            board: p.zones.board.map((c) =>
              c.instanceId === target.instanceId
                ? grantKeyword(c, effect.keyword, s.turnNumber)
                : c,
            ),
          },
        }));
        events.push({
          type: "KeywordGranted",
          instanceId: target.instanceId,
          keyword: effect.keyword,
        });
      }
      return { state: s, events };
    }

    case "draw": {
      const playerId =
        effect.side === "self"
          ? controllerId
          : otherPlayerIdOrSelf(state, controllerId);
      let s = state;
      const events: MatchEvent[] = [];
      for (let i = 0; i < effect.amount; i++) {
        const r = drawOne(s, playerId);
        s = r.state;
        events.push(...r.events);
        const heroCheck = checkHeroDeaths(s);
        s = heroCheck.state;
        events.push(...heroCheck.events);
        if (s.phase === "gameOver") break;
      }
      return { state: s, events };
    }

    case "summon": {
      const playerId =
        effect.side === "self"
          ? controllerId
          : otherPlayerIdOrSelf(state, controllerId);
      const def = ctx.content.get(effect.definitionId);
      let s = state;
      const events: MatchEvent[] = [];
      // Only Creatures can be summoned onto a board; a misconfigured
      // Spell/Artifact definitionId here is silently ignored rather than
      // crashing or corrupting board-zone invariants.
      if (def && def.type === "Creature") {
        for (let i = 0; i < effect.count; i++) {
          if (s.players[playerId]!.zones.board.length >= s.ruleset.boardCap)
            break;
          const seq = s.nextInstanceSeq;
          const attackState = summonEntryAttackState(def);
          const instance: CardInstance = {
            instanceId: `${playerId}-summon-${seq}`,
            definitionId: def.id,
            ownerId: playerId,
            baseAttack: def.attack ?? 0,
            baseHealth: def.health ?? 0,
            damageTaken: 0,
            permanentAttackBuff: 0,
            permanentHealthBuff: 0,
            keywords: [...def.keywords],
            attacksRemaining: attackState.attacksRemaining,
            canAttack: attackState.canAttack,
            divineShieldActive: def.keywords.includes("DivineShield"),
            frozen: false,
            silenced: false,
            durabilityRemaining: null,
            summonedTurn: s.turnNumber,
            frozenOnTurn: null,
          };
          const boardIndex = s.players[playerId]!.zones.board.length;
          s = updatePlayer(s, playerId, (p) => ({
            ...p,
            zones: { ...p.zones, board: [...p.zones.board, instance] },
          }));
          s = { ...s, nextInstanceSeq: seq + 1 };
          events.push({
            type: "MinionSummoned",
            playerId,
            instanceId: instance.instanceId,
            definitionId: instance.definitionId,
            boardIndex,
          });
        }
      }
      return { state: s, events };
    }

    case "sequence":
      // Expanded into the queue by resolveEffects before it ever reaches
      // applyPrimitive.
      return { state, events: [] };

    default: {
      const exhaustive: never = effect;
      return exhaustive;
    }
  }
}

/**
 * Drains `initialQueue` FIFO. Every mutation is immediately followed by the
 * death sweep (`rules/deaths.ts::sweepDeaths`, aura-aware and fixpointed)
 * and a hero-death check; any deathrattles the sweep triggers are pushed to
 * the FRONT of the queue, so they resolve before whatever was next
 * (matches Hearthstone: a chain of deathrattle-kills-another-deathrattle
 * resolves depth-first, in order). If a hero dies at any point, the match
 * ends and the rest of the queue is discarded without further processing.
 *
 * All RNG (`randomEnemyMinion`) is drawn from one `Rng` reconstructed from
 * `state.rngCursor`; the final cursor is written back to the returned state
 * once, after the whole queue drains.
 */
export function resolveEffects(
  state: MatchState,
  initialQueue: QueuedEffect[],
  ctx: EngineContext,
): { state: MatchState; events: MatchEvent[] } {
  if (initialQueue.length === 0) return { state, events: [] };

  const rng = createRng(state.seed, state.rngCursor);
  let current = state;
  const events: MatchEvent[] = [];
  const queue: QueuedEffect[] = [...initialQueue];

  while (queue.length > 0) {
    const item = queue.shift()!;

    if (item.effect.kind === "sequence") {
      const expanded: QueuedEffect[] = item.effect.effects.map(
        (effect: EffectPrimitive) => ({
          ...item,
          effect,
        }),
      );
      queue.unshift(...expanded);
      continue;
    }

    const applied = applyPrimitive(current, item, ctx, rng);
    current = applied.state;
    events.push(...applied.events);

    const sweep = sweepDeaths(current, ctx);
    current = sweep.state;
    events.push(...sweep.events);
    if (sweep.triggered.length > 0) queue.unshift(...sweep.triggered);

    const heroCheck = checkHeroDeaths(current);
    current = heroCheck.state;
    events.push(...heroCheck.events);

    if (current.phase === "gameOver") break;
  }

  return { state: { ...current, rngCursor: rng.cursor }, events };
}
