import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintTicket } from "@gom/protocol";
import type { LobbyStateResponse } from "@gom/protocol";

/**
 * Finding 3: `OnlinePlayPage`'s start effect used to deadlock under React
 * StrictMode's dev-only double-invoke (mount -> cleanup -> mount again):
 * a `startedRef` guard that never reset meant the SECOND invocation
 * returned immediately without ever calling `start()` again, while the
 * FIRST invocation's own `start()` continuation checked a `cancelled`
 * flag that its OWN (first) cleanup had already flipped `true` — so
 * neither invocation ever reached `applyLobby()`, and the page sat on
 * "Joining room..." forever.
 *
 * Also covers finding 10 (honest lobby-polling error after repeated
 * failures), finding 11 (never re-presenting an already-consumed
 * ticket after a reload), and finding 14 (a missing identity at match
 * time is an error state, not a silent freeze).
 */

// `vi.mock` factories are hoisted above every import (and above plain
// top-level `const`s) — `vi.hoisted` is vitest's own escape hatch for
// mock handles a factory AND the test body both need to reference.
const {
  pushMock,
  joinLobbyMock,
  getLobbyMock,
  readyLobbyMock,
  useOnlineMatchMock,
} = vi.hoisted(() => ({
  pushMock: vi.fn(),
  joinLobbyMock: vi.fn(),
  getLobbyMock: vi.fn(),
  readyLobbyMock: vi.fn(),
  useOnlineMatchMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  useSearchParams: () => new URLSearchParams("room=abcdef"),
}));

vi.mock("@/lib/identityClient", () => ({
  mintIdentityToken: vi.fn().mockResolvedValue({
    token: "identity-token-1",
    playerId: "p1",
    exp: 9_999_999_999,
  }),
  IdentityMintError: class IdentityMintError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "IdentityMintError";
      this.status = status;
    }
  },
}));

vi.mock("@/lib/lobbyApi", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/lobbyApi")>("@/lib/lobbyApi");
  return {
    ...actual,
    joinLobby: joinLobbyMock,
    getLobby: getLobbyMock,
    readyLobby: readyLobbyMock,
  };
});

// `game-board.tsx` calls `usePrivy()` unconditionally, which throws
// outside a real `PrivyProvider` — stubbed out here since these tests
// only care about `OnlinePlayPage`'s OWN state machine (lobby polling,
// which ticket gets handed to `useOnlineMatch`), never real gameplay
// rendering.
vi.mock("@/components/game-board", () => ({
  GameBoard: () => <div data-testid="game-board-stub" />,
}));

// Stage 2b: `OnlinePlayPage` now calls `useCollection()` (to offer a
// wallet-backed deck for this seat), which itself calls `usePrivy()` —
// same "throws outside a real PrivyProvider" problem as `game-board.tsx`
// above. Unauthenticated/no-wallet by default: these tests care about
// the lobby state machine, not deck selection, so `useCollection()`
// resolving to "no collection" (falling back to the pre-existing
// starter-deck behavior every assertion here already expects) is exactly
// the right default.
vi.mock("@privy-io/react-auth", () => ({
  usePrivy: () => ({ authenticated: false, user: null }),
}));

vi.mock("@/lib/useOnlineMatch", () => ({
  useOnlineMatch: useOnlineMatchMock,
}));

// Imported AFTER the mocks above (vitest hoists `vi.mock` calls anyway,
// but this keeps the intent explicit).
import OnlinePlayPage from "../page";

const TEST_TICKET_SECRET = "test-only-ticket-secret";

async function signedTicket(matchId: string, jti: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return mintTicket(
    {
      matchId,
      playerId: "p1",
      jti,
      iat: now,
      exp: now + 30,
      aud: "gom-match",
    },
    TEST_TICKET_SECRET,
  );
}

function waitingLobby(): LobbyStateResponse {
  return {
    roomCode: "ABCDEF",
    status: "waiting",
    seats: [{ seat: "p1", ready: false, hasTicket: false, you: true }],
  };
}

function startedLobby(matchId: string, ticket: string): LobbyStateResponse {
  return {
    roomCode: "ABCDEF",
    status: "started",
    seats: [{ seat: "p1", ready: true, hasTicket: true, you: true }],
    matchId,
    ticket,
  };
}

describe("OnlinePlayPage", () => {
  beforeEach(() => {
    joinLobbyMock.mockReset();
    joinLobbyMock.mockResolvedValue(waitingLobby());
    getLobbyMock.mockReset();
    getLobbyMock.mockResolvedValue(waitingLobby());
    readyLobbyMock.mockReset();
    pushMock.mockReset();
    useOnlineMatchMock.mockReset();
    useOnlineMatchMock.mockReturnValue({
      view: undefined,
      authoritativeView: undefined,
      animation: undefined,
      submit: vi.fn(),
      legalCommands: [],
      status: "connecting",
      deadlineAt: null,
      rejection: null,
      matchId: "m1",
      disconnect: vi.fn(),
      // Phase 2c: server-derived pending-card definitions — `{}` (the
      // common case, no pending cards in this match) for every one of
      // this suite's own mocked sessions.
      definitions: {},
    });
    sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("finding 3: under StrictMode's double-invoked effect, the lobby fetch still happens and the page advances past 'Joining room...'", async () => {
    render(
      <StrictMode>
        <OnlinePlayPage />
      </StrictMode>,
    );

    // Without the finding-3 fix, this never resolves — the page deadlocks
    // on the loading screen forever.
    await waitFor(() => {
      expect(screen.getByTestId("online-lobby")).toBeInTheDocument();
    });

    expect(joinLobbyMock).toHaveBeenCalled();
    expect(screen.getByTestId("room-code-display")).toHaveTextContent("ABCDEF");
  });

  it("finding 10: after repeated non-HTTP poll failures, shows an honest error instead of polling silently forever", async () => {
    getLobbyMock.mockRejectedValue(new TypeError("Failed to fetch"));

    render(<OnlinePlayPage />);
    await waitFor(() => {
      expect(screen.getByTestId("online-lobby")).toBeInTheDocument();
    });

    await waitFor(
      () => {
        expect(screen.getByTestId("lobby-error")).toBeInTheDocument();
      },
      { timeout: 10_000 },
    );
    expect(screen.getByTestId("lobby-error").textContent).toMatch(
      /lost the connection/i,
    );
  });

  it("finding 11: a reload that gets back the SAME (already-consumed) ticket connects identity-only instead of re-presenting it", async () => {
    const ticket = await signedTicket("match-1", "jti-already-used");

    // First mount: a fresh ticket nobody has consumed yet — presented as
    // normal, and its jti gets remembered.
    joinLobbyMock.mockResolvedValueOnce(startedLobby("match-1", ticket));
    const first = render(<OnlinePlayPage />);
    await waitFor(() => {
      expect(useOnlineMatchMock).toHaveBeenCalled();
    });
    expect(useOnlineMatchMock.mock.calls[0]![0]).toMatchObject({ ticket });
    first.unmount();

    // "Reload": a fresh page instance, but `Lobby.ts` keeps returning the
    // exact SAME stored ticket for this seat (real server behavior — it
    // never re-mints one) — this browser must recognize it already used
    // this jti and connect identity-only instead.
    useOnlineMatchMock.mockClear();
    joinLobbyMock.mockResolvedValueOnce(startedLobby("match-1", ticket));
    render(<OnlinePlayPage />);
    await waitFor(() => {
      expect(useOnlineMatchMock).toHaveBeenCalled();
    });
    expect(useOnlineMatchMock.mock.calls[0]![0]).toMatchObject({
      ticket: undefined,
    });
  });

  // Finding 14's actual "ready to connect but no identity" decision is a
  // pure function (`decideLobbyUpdate`, `lib/onlineLobby.ts`) unit-tested
  // directly there — it's structurally unreachable through this page's
  // own real call sites (an identity is always minted before `applyLobby`
  // can ever run), so a black-box render here can't honestly exercise it.
  it("still shows an honest error (not a freeze) for an ordinary join failure", async () => {
    joinLobbyMock.mockRejectedValueOnce(new Error("join failed"));

    render(<OnlinePlayPage />);

    await waitFor(() => {
      expect(screen.getByTestId("lobby-error")).toBeInTheDocument();
    });
  });
});
