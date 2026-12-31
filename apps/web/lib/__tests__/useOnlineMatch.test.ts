import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GameClient,
  GameClientOptions,
  GameClientStatus,
} from "../gameClient";

vi.mock("../gameClient", () => ({
  createGameClient: vi.fn(),
}));

// Imported AFTER the mock so `useOnlineMatch.ts` picks up the mocked
// factory — standard vitest hoisting order (`vi.mock` calls are hoisted
// above imports automatically).
import { createGameClient } from "../gameClient";
import { useOnlineMatch } from "../useOnlineMatch";

const mockedCreateGameClient = vi.mocked(createGameClient);

function makeView(overrides: Record<string, unknown> = {}) {
  return {
    matchId: "m1",
    contentVersion: "0.0.0",
    phase: "main" as const,
    turnNumber: 1,
    activePlayerId: "p1",
    you: "p1",
    winnerId: null,
    self: {
      heroHealth: 30,
      heroArmor: 0,
      mana: 5,
      maxMana: 5,
      hand: [],
      board: [],
      graveyard: [],
      artifact: null,
      deckCount: 20,
      fatigueCounter: 0,
      hasMulliganed: true,
    },
    opponent: {
      id: "p2",
      heroHealth: 30,
      heroArmor: 0,
      mana: 5,
      maxMana: 5,
      handCount: 4,
      board: [],
      graveyard: [],
      artifact: null,
      deckCount: 20,
      fatigueCounter: 0,
    },
    ...overrides,
  };
}

interface CapturedClient {
  options: GameClientOptions;
  submit: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  resync: ReturnType<typeof vi.fn>;
  connect: ReturnType<typeof vi.fn>;
  setStatus: (status: GameClientStatus) => void;
}

/** Installs a fake `GameClient` behind `createGameClient` and returns a
 * handle for driving it from a test — `useOnlineMatch.ts` never sees a
 * real socket, so these tests exercise exactly the hook's own gating/
 * pairing logic, nothing about the wire protocol (that's `gameClient.
 * test.ts`'s job). */
function installFakeClient(): CapturedClient {
  let captured!: CapturedClient;
  mockedCreateGameClient.mockImplementation((options: GameClientOptions) => {
    let status: GameClientStatus = "idle";
    const client: GameClient = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      submit: vi.fn().mockReturnValue({ ok: true }),
      resync: vi.fn(),
      get status() {
        return status;
      },
    };
    captured = {
      options,
      submit: client.submit as ReturnType<typeof vi.fn>,
      disconnect: client.disconnect as ReturnType<typeof vi.fn>,
      resync: client.resync as ReturnType<typeof vi.fn>,
      connect: client.connect as ReturnType<typeof vi.fn>,
      setStatus: (s) => {
        status = s;
      },
    };
    return client;
  });
  return new Proxy({} as CapturedClient, {
    get(_target, prop) {
      return (captured as unknown as Record<string, unknown>)[prop as string];
    },
  });
}

function renderOnlineMatch() {
  return renderHook(() =>
    useOnlineMatch({
      matchId: "m1",
      identityToken: "identity-token",
      ticket: "ticket-1",
      getIdentityToken: vi.fn().mockResolvedValue("refreshed"),
      wsUrl: "ws://localhost:8787",
    }),
  );
}

describe("useOnlineMatch", () => {
  beforeEach(() => {
    mockedCreateGameClient.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("submit() is gated with NOT_YOUR_TURN when the authoritative view says it isn't your turn", () => {
    const fake = installFakeClient();
    const { result } = renderOnlineMatch();

    act(() => {
      fake.options.onStatus?.("open");
      fake.options.onView?.(makeView({ activePlayerId: "p2" }) as never, {
        serverSeq: 0,
        deadlineAt: null,
      });
    });

    const outcome = result.current.submit({ type: "EndTurn", playerId: "p1" });

    expect(outcome).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "NOT_YOUR_TURN" }),
    });
    expect(fake.submit).not.toHaveBeenCalled();
  });

  it("submit() does NOT gate Concede on whose turn it is (checkConcede has no such rule)", () => {
    // Regression test: `@gom/engine`'s `checkConcede` only refuses an
    // unknown player or an already-over match — never "it isn't your
    // turn" — so this client-side affordance gate must let a `Concede`
    // through on the opponent's turn exactly like the real engine would.
    // Discovered via `e2e/online-match.spec.ts`'s two-player suite: a
    // seat conceding mid-opponent's-turn was silently refused here before
    // this fix, and the match never reached `MatchEnded`.
    const fake = installFakeClient();
    const { result } = renderOnlineMatch();

    act(() => {
      fake.options.onStatus?.("open");
      fake.options.onView?.(makeView({ activePlayerId: "p2" }) as never, {
        serverSeq: 0,
        deadlineAt: null,
      });
    });

    const outcome = result.current.submit({ type: "Concede", playerId: "p1" });

    expect(outcome).toEqual({ ok: true });
    expect(fake.submit).toHaveBeenCalledWith({
      type: "Concede",
      playerId: "p1",
    });
  });

  it("submit() is gated with DISCONNECTED when the connection status isn't open", () => {
    const fake = installFakeClient();
    const { result } = renderOnlineMatch();

    act(() => {
      fake.options.onView?.(makeView() as never, {
        serverSeq: 0,
        deadlineAt: null,
      });
    });
    // Deliberately never calling onStatus("open") — status stays "idle".

    const outcome = result.current.submit({ type: "EndTurn", playerId: "p1" });

    expect(outcome).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "DISCONNECTED" }),
    });
    expect(fake.submit).not.toHaveBeenCalled();
  });

  it("submit() is gated with ANIMATING while a real animated event is still resolving", () => {
    vi.useFakeTimers();
    const fake = installFakeClient();
    const { result } = renderOnlineMatch();

    act(() => {
      fake.options.onStatus?.("open");
      fake.options.onView?.(makeView() as never, {
        serverSeq: 0,
        deadlineAt: null,
      });
    });
    act(() => {
      fake.options.onEvents?.(
        [
          {
            type: "AttackDeclared",
            playerId: "p1",
            attackerInstanceId: "a1",
            target: { kind: "hero", playerId: "p2" },
          },
        ] as never,
        { serverSeq: 1, deadlineAt: null },
      );
    });
    // The hook's own pairing logic (see useOnlineMatch.ts's doc comment)
    // requested a resync for that batch — deliver the paired view exactly
    // like the real GameClient would once the resync answers.
    act(() => {
      fake.options.onView?.(makeView() as never, {
        serverSeq: 1,
        deadlineAt: null,
      });
    });

    const outcome = result.current.submit({ type: "EndTurn", playerId: "p1" });

    expect(outcome).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "ANIMATING" }),
    });
    expect(fake.submit).not.toHaveBeenCalled();
  });

  it("submit() delegates to the underlying GameClient when it's your turn, the connection is open, and nothing is animating", () => {
    const fake = installFakeClient();
    const { result } = renderOnlineMatch();

    act(() => {
      fake.options.onStatus?.("open");
      fake.options.onView?.(makeView() as never, {
        serverSeq: 0,
        deadlineAt: null,
      });
    });

    const outcome = result.current.submit({ type: "EndTurn", playerId: "p1" });

    expect(outcome).toEqual({ ok: true });
    expect(fake.submit).toHaveBeenCalledWith({
      type: "EndTurn",
      playerId: "p1",
    });
  });

  it("pairs an events batch with the NEXT onView call and feeds both into the animation queue (view updates to match)", () => {
    const fake = installFakeClient();
    const { result } = renderOnlineMatch();

    act(() => {
      fake.options.onView?.(makeView({ turnNumber: 1 }) as never, {
        serverSeq: 0,
        deadlineAt: null,
      });
    });
    expect(result.current.view).toMatchObject({ turnNumber: 1 });

    act(() => {
      fake.options.onEvents?.(
        [{ type: "TurnStarted", playerId: "p1", turnNumber: 2 }] as never,
        { serverSeq: 1, deadlineAt: 12_345 },
      );
    });
    expect(fake.resync).toHaveBeenCalledTimes(1);

    act(() => {
      fake.options.onView?.(makeView({ turnNumber: 2 }) as never, {
        serverSeq: 1,
        deadlineAt: 12_345,
      });
    });

    expect(result.current.authoritativeView).toMatchObject({ turnNumber: 2 });
    expect(result.current.deadlineAt).toBe(12_345);
  });

  it("finding 2: multiple events batches arriving before ONE resync reply are combined into a single step, not mis-paired one at a time", async () => {
    vi.useFakeTimers();
    const fake = installFakeClient();
    const { result } = renderOnlineMatch();

    act(() => {
      fake.options.onView?.(makeView({ turnNumber: 1 }) as never, {
        serverSeq: 0,
        deadlineAt: null,
      });
    });

    act(() => {
      fake.options.onEvents?.(
        [{ type: "TurnStarted", playerId: "p1", turnNumber: 2 }] as never,
        { serverSeq: 1, deadlineAt: null },
      );
      // A second live batch arrives before the resync() above is ever
      // answered — the old one-batch-per-resync design would have queued
      // this separately and requested a SECOND resync() for it.
      fake.options.onEvents?.(
        [{ type: "TurnStarted", playerId: "p2", turnNumber: 3 }] as never,
        { serverSeq: 2, deadlineAt: null },
      );
    });

    expect(fake.resync).toHaveBeenCalledTimes(1);

    act(() => {
      fake.options.onView?.(makeView({ turnNumber: 3 }) as never, {
        serverSeq: 2,
        deadlineAt: null,
      });
    });

    // No second resync() for a "leftover" batch — both were drained and
    // combined into ONE step already paired with this single reply.
    expect(fake.resync).toHaveBeenCalledTimes(1);

    await vi.runAllTimersAsync();
    expect(result.current.view).toMatchObject({ turnNumber: 3 });
    expect(result.current.authoritativeView).toMatchObject({ turnNumber: 3 });
  });

  it("finding 6: a combined batch bigger than the fast-forward threshold jumps the view immediately without animating", () => {
    const fake = installFakeClient();
    const { result } = renderOnlineMatch();

    act(() => {
      fake.options.onView?.(makeView({ turnNumber: 1 }) as never, {
        serverSeq: 0,
        deadlineAt: null,
      });
    });

    // Six TurnStarted events would each hold a 1000ms turn banner if
    // animated normally — well past the fast-forward threshold.
    const bigBatch = Array.from({ length: 6 }, (_, i) => ({
      type: "TurnStarted",
      playerId: i % 2 === 0 ? "p1" : "p2",
      turnNumber: i + 2,
    }));

    act(() => {
      fake.options.onEvents?.(bigBatch as never, {
        serverSeq: 6,
        deadlineAt: null,
      });
    });
    act(() => {
      fake.options.onView?.(makeView({ turnNumber: 7 }) as never, {
        serverSeq: 6,
        deadlineAt: null,
      });
    });

    // No fake timers installed/advanced at all — this only passes if the
    // step applied synchronously with no per-event animation delay.
    expect(result.current.view).toMatchObject({ turnNumber: 7 });
    expect(result.current.animation?.resolving).toBe(false);
  });

  it("disconnect() delegates to the underlying GameClient", () => {
    const fake = installFakeClient();
    const { result } = renderOnlineMatch();

    act(() => {
      result.current.disconnect();
    });

    expect(fake.disconnect).toHaveBeenCalledTimes(1);
  });
});
