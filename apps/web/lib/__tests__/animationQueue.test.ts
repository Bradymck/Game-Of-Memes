import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchEvent, PlayerView } from "@gom/engine";
import {
  ANIMATION_DURATIONS_MS,
  createAnimationQueue,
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

  it("stops updating after dispose()", async () => {
    const initial = makeView({ turnNumber: 1 });
    const queue = createAnimationQueue(initial);
    queue.dispose();

    queue.push({ view: makeView({ turnNumber: 99 }), events: [] });
    await vi.runAllTimersAsync();

    expect(queue.getSnapshot().view.turnNumber).toBe(1);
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
