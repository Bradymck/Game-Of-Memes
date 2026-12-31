import type { MatchEndReason, MatchEvent, PlayerView } from "@gom/engine";

/**
 * Sequential animation scheduler for a `LocalMatch`'s event stream.
 *
 * DESIGN: `LocalMatch.subscribe` (see `localMatch.ts`) fires one callback
 * per individually-applied command (human or AI), each carrying that
 * command's own `MatchEvent[]` plus the resulting authoritative
 * `PlayerView` — call each of those a "step". This queue accepts steps via
 * `push()` and replays them ONE AT A TIME, with a real client-side delay
 * per event, via `getSnapshot().view` — a DISPLAYED view that lags the
 * authoritative one until its step's animations finish playing.
 *
 * Per-event handling inside a step:
 *   - Most event types set a transient flag (attacking/damage number/dying/
 *     entering/turn banner), hold it for that event's fixed duration, then
 *     clear it before moving to the step's next event — so two events in
 *     the same step still play in visible sequence, not simultaneously.
 *   - `MinionDied` is the one exception: its `dyingInstanceIds` entry is
 *     deliberately NOT cleared when its own hold ends. It stays until the
 *     step's `view` itself flips (see `drain()` below), because flipping
 *     `view` is what actually removes the dead minion from the rendered
 *     board — clearing the "dying" (dissolve) CSS class first would jump-cut
 *     the corpse away for one frame before the view-swap removes it.
 *   - `view` only flips once EVERY event in a step has finished playing —
 *     "keep a displayed view that advances as animations complete" is
 *     implemented at step granularity, not per-event. A step can therefore
 *     hold its dying minion on screen slightly longer than its own 1200ms
 *     (if later events in the same step still have to play out first) —
 *     acceptable: the minion is never removed too EARLY, only sometimes a
 *     little late, and per-command steps in this engine rarely carry more
 *     than a couple of trailing events after a death.
 *
 * `matchStats`/`matchEndReason` are updated synchronously inside `push()`
 * (not the playback loop above) specifically so they are never lost to
 * React's synchronous-update batching: a single `submit()` call can drive
 * several AI commands through `push()` before React ever re-renders, and a
 * value only ever set once *animation playback* reaches it could silently
 * skip an intermediate step's contribution. Reading state out of a pull-
 * based snapshot (`getSnapshot()`), rather than accumulating from a
 * React-state history of raw events, is what keeps these exact regardless
 * of how many steps land in one JS tick.
 */

export const ANIMATION_DURATIONS_MS = {
  attack: 450,
  damage: 450,
  death: 1200,
  enter: 350,
  turnBanner: 1000,
} as const;

export interface TurnBanner {
  playerId: string;
  turnNumber: number;
}

export interface MatchStats {
  /** `CardPlayed` events where `playerId === view.you`, counted live as
   * steps are pushed (see the module doc comment on why this can't wait
   * for playback). */
  cardsPlayedByYou: number;
  /** Sum of `DamageDealt.amount` where `targetPlayerId === view.opponent.id`
   * — i.e. damage landed on the opponent's HERO specifically (minion
   * trades are not counted: the view doesn't cheaply tell us who dealt
   * them, only who received them, so "damage dealt" here means "damage
   * dealt to the opponent's face", not total combat damage). */
  damageDealtToOpponentHero: number;
}

export interface AnimationSnapshot {
  view: PlayerView;
  attackingInstanceIds: ReadonlySet<string>;
  /** Keyed by `instanceId`, or `` `hero:${playerId}` `` for hero-targeted
   * damage/heal/fatigue. Positive = damage, negative = heal (matches
   * `VTTDamageNumber`'s existing sign convention: `damage > 0 ? -N : +N`). */
  damageByKey: ReadonlyMap<string, number>;
  dyingInstanceIds: ReadonlySet<string>;
  enteringInstanceIds: ReadonlySet<string>;
  turnBanner: TurnBanner | null;
  matchStats: MatchStats;
  matchEndReason: MatchEndReason | null;
  /** True from the moment a step is `push()`-ed until every step queued so
   * far has fully finished playing (`view` has caught up to the
   * authoritative state that produced it). A consumer (`game-board.tsx`)
   * uses this to block gameplay input while `view` is still lagging the
   * authoritative state — see that file's own doc comment and
   * `useLocalMatch.ts`'s `submit` wrapper, which refuses a command
   * client-side while this is true rather than ever forwarding it to
   * `LocalMatch.submit`. Flips true SYNCHRONOUSLY inside `push()` (the
   * same tick a `submit()` call produces a step), so a re-render right
   * after a click already reflects it — never lags a full animation step
   * behind the way `view` deliberately does. */
  resolving: boolean;
}

export interface AnimationStep {
  view: PlayerView;
  events: MatchEvent[];
  /** Finding 6: skip per-event animation entirely and jump `view` straight
   * to this step's authoritative state — for a reconnect/backfill tail
   * large enough that playing it out one event at a time would otherwise
   * block real input (a player reconnecting into their own turn getting
   * locked out until the server's own Timeout) or take visibly too long.
   * `matchStats`/`matchEndReason` are still recomputed from `events`
   * exactly like a normal step (see `push()`) — only the VISUAL replay is
   * skipped, never the bookkeeping. */
  immediate?: boolean;
}

export interface AnimationQueue {
  push(step: AnimationStep): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): AnimationSnapshot;
  dispose(): void;
}

function damageKey(
  targetInstanceId: string | null,
  targetPlayerId: string | null,
): string | null {
  if (targetInstanceId) return targetInstanceId;
  if (targetPlayerId) return `hero:${targetPlayerId}`;
  return null;
}

/**
 * A `setTimeout`-backed delay whose promise ALWAYS settles — including on
 * `cancel()` — never left dangling. Extracted as its own tiny unit (rather
 * than inlined as a bare `wait()` closure returning a `new Promise` with no
 * way to resolve it early) specifically because the inline version was the
 * root cause of a real bug: `AnimationQueue.dispose()` called mid-wait used
 * to only `clearTimeout` the pending timer, which prevents the timer's own
 * callback from ever running — but that callback was ALSO the only thing
 * that ever resolved the promise a `playEvent`/`drain` call was `await`ing,
 * so disposing mid-wait left that specific promise (and the `async`
 * function suspended on it) permanently unsettled. `cancel()` below
 * resolves it immediately instead, exactly like a real timer firing early.
 */
export function createCancellableDelay(ms: number): {
  promise: Promise<void>;
  cancel: () => void;
} {
  let resolveFn!: () => void;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
    if (ms <= 0) {
      resolve();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      resolve();
    }, ms);
  });
  return {
    promise,
    cancel(): void {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolveFn();
    },
  };
}

export function createAnimationQueue(initialView: PlayerView): AnimationQueue {
  let snapshot: AnimationSnapshot = {
    view: initialView,
    attackingInstanceIds: new Set(),
    damageByKey: new Map(),
    dyingInstanceIds: new Set(),
    enteringInstanceIds: new Set(),
    turnBanner: null,
    matchStats: { cardsPlayedByYou: 0, damageDealtToOpponentHero: 0 },
    matchEndReason: null,
    resolving: false,
  };
  const listeners = new Set<() => void>();
  const pending: AnimationStep[] = [];
  let processing = false;
  let disposed = false;
  let currentDelay: ReturnType<typeof createCancellableDelay> | null = null;
  /** Finding 6: bumped by every `immediate` (fast-forward) push. A normal
   * step already mid-`drain()` when a fast-forward jump happens (e.g. a
   * reconnect backfill lands while the previous, still-connected step's
   * death animation hasn't finished holding yet) captures the epoch it
   * started with and, once its own `wait()`s finish, checks it's still
   * current before applying `patch({view: step.view, ...})` — otherwise
   * that stale step would silently roll the just-fast-forwarded view
   * BACKWARD the moment its own delayed animation finally resolves. */
  let epoch = 0;

  function notify(): void {
    for (const listener of listeners) listener();
  }

  function patch(partial: Partial<AnimationSnapshot>): void {
    // Once disposed, this queue has no more listeners (cleared below) and
    // nothing should observe further snapshot mutations — a `wait()`
    // continuation that resumes because `dispose()` cancelled it (see
    // `createCancellableDelay` above) would otherwise still write into a
    // torn-down queue's snapshot.
    if (disposed) return;
    snapshot = { ...snapshot, ...partial };
    notify();
  }

  function wait(ms: number): Promise<void> {
    if (disposed || ms <= 0) return Promise.resolve();
    const delay = createCancellableDelay(ms);
    currentDelay = delay;
    return delay.promise.then(() => {
      if (currentDelay === delay) currentDelay = null;
    });
  }

  interface WorkingSets {
    attacking: Set<string>;
    damage: Map<string, number>;
    dying: Set<string>;
    entering: Set<string>;
  }

  async function playEvent(
    event: MatchEvent,
    working: WorkingSets,
  ): Promise<void> {
    switch (event.type) {
      case "TurnStarted": {
        patch({
          turnBanner: {
            playerId: event.playerId,
            turnNumber: event.turnNumber,
          },
        });
        await wait(ANIMATION_DURATIONS_MS.turnBanner);
        patch({ turnBanner: null });
        return;
      }
      case "AttackDeclared": {
        working.attacking.add(event.attackerInstanceId);
        patch({ attackingInstanceIds: new Set(working.attacking) });
        await wait(ANIMATION_DURATIONS_MS.attack);
        working.attacking.delete(event.attackerInstanceId);
        patch({ attackingInstanceIds: new Set(working.attacking) });
        return;
      }
      case "DamageDealt": {
        const key = damageKey(event.targetInstanceId, event.targetPlayerId);
        if (!key) return;
        working.damage.set(key, event.amount);
        patch({ damageByKey: new Map(working.damage) });
        await wait(ANIMATION_DURATIONS_MS.damage);
        working.damage.delete(key);
        patch({ damageByKey: new Map(working.damage) });
        return;
      }
      case "HealApplied": {
        const key = damageKey(event.targetInstanceId, event.targetPlayerId);
        if (!key) return;
        working.damage.set(key, -event.amount);
        patch({ damageByKey: new Map(working.damage) });
        await wait(ANIMATION_DURATIONS_MS.damage);
        working.damage.delete(key);
        patch({ damageByKey: new Map(working.damage) });
        return;
      }
      case "FatigueDamage": {
        const key = `hero:${event.playerId}`;
        working.damage.set(key, event.amount);
        patch({ damageByKey: new Map(working.damage) });
        await wait(ANIMATION_DURATIONS_MS.damage);
        working.damage.delete(key);
        patch({ damageByKey: new Map(working.damage) });
        return;
      }
      case "MinionDied": {
        working.dying.add(event.instanceId);
        patch({ dyingInstanceIds: new Set(working.dying) });
        await wait(ANIMATION_DURATIONS_MS.death);
        // Intentionally left in `working.dying` — see the module doc
        // comment on why the corpse is cleared by the step's `view` flip
        // in `drain()`, not here.
        return;
      }
      case "CardPlayed":
      case "MinionSummoned": {
        working.entering.add(event.instanceId);
        patch({ enteringInstanceIds: new Set(working.entering) });
        await wait(ANIMATION_DURATIONS_MS.enter);
        working.entering.delete(event.instanceId);
        patch({ enteringInstanceIds: new Set(working.entering) });
        return;
      }
      default:
        // MatchStarted, CardDrawn, CardBurned, DeathrattleTriggered,
        // BuffApplied, KeywordGranted, Silenced, Frozen, ArtifactDestroyed,
        // MatchEnded: no dedicated transient effect. Board-affecting
        // outcomes (keywords/frozen/board contents) are read straight off
        // `MinionView` once `view` flips; `MatchEnded`'s outcome is the
        // flipped view's own `phase === "gameOver"`, which the board reads
        // directly to show the game-over screen — no separate signal
        // needed here.
        return;
    }
  }

  async function drain(): Promise<void> {
    if (processing || disposed) return;
    processing = true;
    const working: WorkingSets = {
      attacking: new Set(),
      damage: new Map(),
      dying: new Set(),
      entering: new Set(),
    };
    while (pending.length > 0 && !disposed) {
      const step = pending.shift()!;
      // Finding 6: captured PER STEP, not once for the whole `drain()`
      // call — an `immediate` push (see `push()` below) clears `pending`
      // and bumps `epoch` synchronously, but can only do that BETWEEN
      // event-by-event `await`s here, never in the middle of one.
      const stepEpoch = epoch;
      for (const event of step.events) {
        if (disposed) break;
        await playEvent(event, working);
      }
      if (disposed) break;
      working.dying.clear();
      if (epoch === stepEpoch) {
        patch({ view: step.view, dyingInstanceIds: new Set() });
      }
      // else: a fast-forward jumped past this step while its own events
      // were still playing out (see `epoch`'s doc comment) — its working
      // sets are irrelevant now (the fast-forward's own patch already
      // cleared every transient set) and `pending` is already empty, so
      // the loop below simply exits without re-applying a stale view.
    }
    processing = false;
    // Every queued step has now fully played (view has caught up) — or
    // this queue was disposed, in which case `patch` is already a no-op
    // and nothing should observe `resolving` flipping anyway.
    patch({ resolving: pending.length > 0 });
  }

  return {
    push(step: AnimationStep): void {
      if (disposed) return;

      // Synchronous, playback-independent bookkeeping — see the module doc
      // comment on why this can't wait for `drain()`.
      let { cardsPlayedByYou, damageDealtToOpponentHero } = snapshot.matchStats;
      let matchEndReason = snapshot.matchEndReason;
      for (const event of step.events) {
        if (event.type === "CardPlayed" && event.playerId === step.view.you) {
          cardsPlayedByYou += 1;
        }
        if (
          event.type === "DamageDealt" &&
          event.targetPlayerId === step.view.opponent.id
        ) {
          damageDealtToOpponentHero += event.amount;
        }
        if (event.type === "MatchEnded") {
          matchEndReason = event.reason;
        }
      }
      if (step.immediate) {
        // Finding 6: fast-forward — stats/`matchEndReason` above are
        // still computed from the FULL `step.events`, exactly like a
        // normal push, but the view jumps straight to `step.view` with no
        // per-event animation at all. Invalidates (via `epoch`) any
        // OLDER step still mid-playback in `drain()` so it can't resolve
        // its own delayed `wait()` later and roll the view back — see
        // `epoch`'s and `drain()`'s doc comments — and drops every
        // still-queued normal step: `step.view` is already the fully
        // up-to-date authoritative state, so anything else waiting in
        // `pending` is superseded by definition.
        epoch += 1;
        pending.length = 0;
        currentDelay?.cancel();
        currentDelay = null;
        patch({
          matchStats: { cardsPlayedByYou, damageDealtToOpponentHero },
          matchEndReason,
          view: step.view,
          attackingInstanceIds: new Set(),
          damageByKey: new Map(),
          dyingInstanceIds: new Set(),
          enteringInstanceIds: new Set(),
          turnBanner: null,
          resolving: false,
        });
        return;
      }

      // `resolving` always flips to `true` here (even if it already was),
      // in the same patch as any changed stats — see the module doc
      // comment: this must happen SYNCHRONOUSLY within `push()`, not once
      // `drain()` gets around to this step, so a caller re-rendering right
      // after `submit()` already sees it.
      patch({
        matchStats: { cardsPlayedByYou, damageDealtToOpponentHero },
        matchEndReason,
        resolving: true,
      });

      pending.push(step);
      void drain();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot(): AnimationSnapshot {
      return snapshot;
    },
    dispose(): void {
      disposed = true;
      pending.length = 0;
      // Resolves (rather than just clearing) any in-flight `wait()` —
      // see `createCancellableDelay`'s doc comment for the bug this fixes.
      currentDelay?.cancel();
      currentDelay = null;
      listeners.clear();
    },
  };
}
