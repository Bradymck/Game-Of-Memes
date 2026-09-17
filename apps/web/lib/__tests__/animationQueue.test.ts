import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchEvent, PlayerView } from "@gom/engine";
import {
  ANIMATION_DURATIONS_MS,
  createAnimationQueue,
  createCancellableDelay,
} from "../animationQueue";

function makeView(overrides: Partial<PlayerView> = {}): PlayerView {
  return {
    matchId: "m1",
    contentVersion: "0.0.0-test",
    phase: "main",
    turnNumber: 1,
    activePlayerId: "human",
    you: "human",
    winnerId: null,
    self: {
      heroHealth: 30,
      heroArmor: 0,
      mana: 1,
      maxMana: 1,
      hand: [],
      board: [],
      graveyard: [],
      artifact: null,
      deckCount: 26,
      fatigueCounter: 0,
      hasMulliganed: true,
    },
    opponent: {
      id: "ai",
      heroHealth: 30,
      heroArmor: 0,
      mana: 1,
      maxMana: 1,
      handCount: 4,
      board: [],
      graveyard: [],
      artifact: null,
      deckCount: 26,
      fatigueCounter: 0,
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createAnimationQueue", () => {
  it("flips to the step's view once a step with no events is drained", async () => {
    const initial = makeView({ turnNumber: 1 });
    const queue = createAnimationQueue(initial);
    const next = makeView({ turnNumber: 2 });

    queue.push({ view: next, events: [] });
    await vi.runAllTimersAsync();

    expect(queue.getSnapshot().view).toBe(next);
  });

  it("holds AttackDeclared's attackingInstanceIds for its full duration, then clears it", async () => {
    const initial = makeView();
    const queue = createAnimationQueue(initial);
    const events: MatchEvent[] = [
      {
        type: "AttackDeclared",
        playerId: "human",
        attackerInstanceId: "atk1",
        target: { kind: "hero", playerId: "ai" },
      },
    ];
    queue.push({ view: makeView({ turnNumber: 2 }), events });

    await vi.advanceTimersByTimeAsync(1);
    expect(queue.getSnapshot().attackingInstanceIds.has("atk1")).toBe(true);

    await vi.advanceTimersByTimeAsync(ANIMATION_DURATIONS_MS.attack + 10);
    expect(queue.getSnapshot().attackingInstanceIds.has("atk1")).toBe(false);
    // The step's view has flipped now that its one event finished playing.
    expect(queue.getSnapshot().view.turnNumber).toBe(2);
  });

  it("keeps a dying minion in dyingInstanceIds until the step's view flips, not just its own hold", async () => {
    const initial = makeView();
    const queue = createAnimationQueue(initial);
    const events: MatchEvent[] = [
      {
        type: "MinionDied",
        playerId: "ai",
        instanceId: "dead1",
        definitionId: "def1",
      },
      // A trailing event in the SAME step — the dying flag must survive
      // through it too, per the module's documented step-granularity flip.
      { type: "TurnStarted", playerId: "human", turnNumber: 2 },
    ];
    queue.push({ view: makeView({ turnNumber: 2 }), events });

    await vi.advanceTimersByTimeAsync(ANIMATION_DURATIONS_MS.death + 10);
    // Death hold elapsed, but the TurnStarted event is still playing —
    // the minion must still be "dying" (on the OLD view) at this point.
    expect(queue.getSnapshot().dyingInstanceIds.has("dead1")).toBe(true);
    expect(queue.getSnapshot().view.turnNumber).toBe(1);

    await vi.advanceTimersByTimeAsync(ANIMATION_DURATIONS_MS.turnBanner + 10);
    expect(queue.getSnapshot().dyingInstanceIds.has("dead1")).toBe(false);
    expect(queue.getSnapshot().view.turnNumber).toBe(2);
  });

  it("accumulates matchStats synchronously on push, before any timer advances", () => {
    const initial = makeView();
    const queue = createAnimationQueue(initial);
    const events: MatchEvent[] = [
      {
        type: "CardPlayed",
        playerId: "human",
        instanceId: "c1",
        definitionId: "def1",
      },
      {
        type: "DamageDealt",
        sourceInstanceId: null,
        targetInstanceId: null,
        targetPlayerId: "ai",
        amount: 5,
      },
    ];
    queue.push({ view: makeView(), events });

    // No timers advanced at all — stats must already reflect both events.
    expect(queue.getSnapshot().matchStats).toEqual({
      cardsPlayedByYou: 1,
      damageDealtToOpponentHero: 5,
    });
  });

  it("does not count a CardPlayed by the opponent or damage dealt to your own hero", () => {
    const initial = makeView();
    const queue = createAnimationQueue(initial);
    const events: MatchEvent[] = [
      {
        type: "CardPlayed",
        playerId: "ai",
        instanceId: "c1",
        definitionId: "def1",
      },
      {
        type: "DamageDealt",
        sourceInstanceId: null,
        targetInstanceId: null,
        targetPlayerId: "human",
        amount: 3,
      },
    ];
    queue.push({ view: makeView(), events });

    expect(queue.getSnapshot().matchStats).toEqual({
      cardsPlayedByYou: 0,
      damageDealtToOpponentHero: 0,
    });
  });

  it("captures the MatchEnded reason synchronously", () => {
    const initial = makeView();
    const queue = createAnimationQueue(initial);
    queue.push({
      view: makeView({ phase: "gameOver", winnerId: "human" }),
      events: [{ type: "MatchEnded", reason: "hero_death", winnerId: "human" }],
    });

    expect(queue.getSnapshot().matchEndReason).toBe("hero_death");
  });

  it("processes multiple queued steps in order", async () => {
    const initial = makeView({ turnNumber: 1 });
    const queue = createAnimationQueue(initial);

    queue.push({ view: makeView({ turnNumber: 2 }), events: [] });
    queue.push({ view: makeView({ turnNumber: 3 }), events: [] });

    await vi.runAllTimersAsync();
    expect(queue.getSnapshot().view.turnNumber).toBe(3);
  });

  it("finding 6: an immediate step jumps straight to its view with no animation and never blocks (resolving: false)", () => {
    const initial = makeView({ turnNumber: 1 });
    const queue = createAnimationQueue(initial);
    const events: MatchEvent[] = [
      {
        type: "AttackDeclared",
        playerId: "human",
        attackerInstanceId: "atk1",
        target: { kind: "hero", playerId: "ai" },
      },
      { type: "TurnStarted", playerId: "ai", turnNumber: 2 },
    ];

    queue.push({ view: makeView({ turnNumber: 2 }), events, immediate: true });

    // No timer advanced at all — the view already flipped and nothing is
    // "resolving" (a reconnecting player must be able to act immediately,
    // never locked out waiting for a serial replay to finish).
    const snapshot = queue.getSnapshot();
    expect(snapshot.view.turnNumber).toBe(2);
    expect(snapshot.resolving).toBe(false);
    expect(snapshot.attackingInstanceIds.size).toBe(0);
    expect(snapshot.turnBanner).toBeNull();
  });

  it("finding 6: an immediate step still recomputes matchStats from its full event list", () => {
    const queue = createAnimationQueue(makeView());
    const events: MatchEvent[] = [
      {
        type: "CardPlayed",
        playerId: "human",
        instanceId: "c1",
        definitionId: "def1",
      },
      {
        type: "DamageDealt",
        sourceInstanceId: null,
        targetInstanceId: null,
        targetPlayerId: "ai",
        amount: 4,
      },
    ];

    queue.push({ view: makeView({ turnNumber: 2 }), events, immediate: true });

    expect(queue.getSnapshot().matchStats).toEqual({
      cardsPlayedByYou: 1,
      damageDealtToOpponentHero: 4,
    });
  });

  it("finding 6: an immediate push invalidates an OLDER step still mid-animation so it can never roll the view back afterward", async () => {
    const queue = createAnimationQueue(makeView({ turnNumber: 1 }));
    // A normal step whose MinionDied hold (1200ms) is still in flight when
    // the fast-forward below lands.
    queue.push({
      view: makeView({ turnNumber: 2 }),
      events: [
        {
          type: "MinionDied",
          playerId: "ai",
          instanceId: "m1",
          definitionId: "def1",
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(10); // MinionDied's wait() is pending

    queue.push({
      view: makeView({ turnNumber: 5 }),
      events: [],
      immediate: true,
    });
    expect(queue.getSnapshot().view.turnNumber).toBe(5);

    // Letting the OLD step's 1200ms death hold finish must never resolve
    // and overwrite the fast-forwarded view with the stale turnNumber: 2.
    await vi.runAllTimersAsync();
    expect(queue.getSnapshot().view.turnNumber).toBe(5);
  });

  it("stops updating after dispose()", async () => {
    const initial = makeView({ turnNumber: 1 });
    const queue = createAnimationQueue(initial);
    queue.dispose();

    queue.push({ view: makeView({ turnNumber: 99 }), events: [] });
    await vi.runAllTimersAsync();

    expect(queue.getSnapshot().view.turnNumber).toBe(1);
  });

  it("resolving flips true synchronously on push, before any timer advances", () => {
    const queue = createAnimationQueue(makeView());
    expect(queue.getSnapshot().resolving).toBe(false);

    queue.push({
      view: makeView({ turnNumber: 2 }),
      events: [{ type: "TurnStarted", playerId: "human", turnNumber: 2 }],
    });

    // No timers advanced — a caller re-rendering right after submit()
    // (which calls push() synchronously) must already see this.
    expect(queue.getSnapshot().resolving).toBe(true);
  });

  it("resolving flips back to false once every queued step has fully played", async () => {
    const queue = createAnimationQueue(makeView());
    queue.push({
      view: makeView({ turnNumber: 2 }),
      events: [{ type: "TurnStarted", playerId: "human", turnNumber: 2 }],
    });
    expect(queue.getSnapshot().resolving).toBe(true);

    await vi.runAllTimersAsync();

    expect(queue.getSnapshot().resolving).toBe(false);
    expect(queue.getSnapshot().view.turnNumber).toBe(2);
  });

  it("resolving stays true across multiple queued steps until the last one drains", async () => {
    const queue = createAnimationQueue(makeView({ turnNumber: 1 }));
    queue.push({ view: makeView({ turnNumber: 2 }), events: [] });
    queue.push({
      view: makeView({ turnNumber: 3 }),
      events: [{ type: "TurnStarted", playerId: "ai", turnNumber: 3 }],
    });

    await vi.advanceTimersByTimeAsync(1);
    expect(queue.getSnapshot().resolving).toBe(true);

    await vi.runAllTimersAsync();
    expect(queue.getSnapshot().resolving).toBe(false);
  });

  it("notifies subscribers on every patch", () => {
    const initial = makeView();
    const queue = createAnimationQueue(initial);
    let calls = 0;
    const unsubscribe = queue.subscribe(() => {
      calls += 1;
    });

    queue.push({
      view: makeView(),
      events: [
        {
          type: "CardPlayed",
          playerId: "human",
          instanceId: "c1",
          definitionId: "def1",
        },
      ],
    });

    expect(calls).toBeGreaterThan(0);
    unsubscribe();
  });
});

/**
 * `AnimationQueue.dispose()` uses `createCancellableDelay` internally for
 * every `wait()` — these tests cover the exact fix for a real bug: the old
 * inline `wait()` only ever resolved via its `setTimeout` callback, so
 * `dispose()`'s `clearTimeout` (which must stop the timer from firing)
 * left that promise — and the `playEvent`/`drain` async function suspended
 * on it — permanently unsettled instead of ever completing. `cancel()`
 * resolves the promise itself rather than relying solely on the timer.
 */
describe("createCancellableDelay", () => {
  it("resolves immediately when cancelled, instead of leaving the promise pending on a cleared timer", async () => {
    vi.useRealTimers();
    const { promise, cancel } = createCancellableDelay(10_000);
    let settled = false;
    void promise.then(() => {
      settled = true;
    });

    expect(settled).toBe(false);
    cancel();
    // Flush the microtask the resolved promise's `.then` runs on.
    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(true);
    vi.useFakeTimers();
  });

  it("resolves on its own after ms elapses when never cancelled", async () => {
    const { promise } = createCancellableDelay(500);
    let settled = false;
    void promise.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(499);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(2);
    expect(settled).toBe(true);
  });
});
