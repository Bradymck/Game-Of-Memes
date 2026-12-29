import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_RULESET } from "@gom/engine";
import { STARTER_SET } from "@gom/content";

const { mockUsePrivy, pushMock, gameBoardSpy } = vi.hoisted(() => ({
  mockUsePrivy: vi.fn(),
  pushMock: vi.fn(),
  gameBoardSpy: vi.fn(),
}));

vi.mock("@privy-io/react-auth", () => ({
  usePrivy: () => mockUsePrivy(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock("@/components/arcade-wallet-button", () => ({
  ArcadeWalletButton: () => <div data-testid="wallet-button-stub" />,
}));

vi.mock("@/components/game-board", () => ({
  GameBoard: (props: unknown) => {
    gameBoardSpy(props);
    return <div data-testid="game-board-stub" />;
  },
}));

vi.mock("@/lib/useLocalMatch", () => ({
  useLocalMatch: (opts: unknown) => ({
    view: undefined,
    authoritativeView: undefined,
    animation: undefined,
    submit: vi.fn(),
    legalCommands: [],
    restart: vi.fn(),
    _opts: opts,
  }),
}));

import { clearBuiltDeck, setBuiltDeck } from "@/lib/deckStore";
import Home from "../page";

const STARTER_DECK_IDS = STARTER_SET.slice(0, DEFAULT_RULESET.deckSize).map(
  (d) => d.id,
);

describe("Home pre-match screen", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    clearBuiltDeck();
    window.sessionStorage.clear();
    pushMock.mockReset();
    gameBoardSpy.mockReset();
    mockUsePrivy.mockReturnValue({
      authenticated: false,
      user: null,
      login: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
    clearBuiltDeck();
    window.sessionStorage.clear();
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("re-enables the collection button when the wallet disconnects while loading", async () => {
    mockUsePrivy.mockReturnValue({
      authenticated: true,
      user: { wallet: { address: "0xabc123" } },
      login: vi.fn(),
    });
    const pendingFetch = new Promise<Response>(() => {});
    global.fetch = vi
      .fn()
      .mockReturnValue(pendingFetch) as unknown as typeof fetch;

    const { rerender } = render(<Home />);

    const collectionButton = screen.getByTestId(
      "play-collection-button",
    ) as HTMLButtonElement;
    await waitFor(() => expect(collectionButton.disabled).toBe(true));

    act(() => {
      mockUsePrivy.mockReturnValue({
        authenticated: false,
        user: null,
        login: vi.fn(),
      });
    });
    rerender(<Home />);

    expect(collectionButton.disabled).toBe(false);
    expect(collectionButton.textContent).toMatch(/connect wallet/i);
  });

  it("starts a match with a saved starter deck as a guest without a wallet", async () => {
    setBuiltDeck({ definitionIds: STARTER_DECK_IDS });

    render(<Home />);

    const playBuiltButton = await screen.findByTestId("play-built-deck-button");
    fireEvent.click(playBuiltButton);

    await waitFor(() =>
      expect(screen.getByTestId("game-board-stub")).toBeTruthy(),
    );
    expect(screen.queryByTestId("collection-error")).toBeNull();
    expect(gameBoardSpy).toHaveBeenCalledTimes(1);
  });

  it("starts a match with a saved starter deck after a failed collection fetch", async () => {
    setBuiltDeck({ definitionIds: STARTER_DECK_IDS });
    mockUsePrivy.mockReturnValue({
      authenticated: true,
      user: { wallet: { address: "0xdead" } },
      login: vi.fn(),
    });
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "WIELD_API_KEY not configured" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    render(<Home />);

    const collectionButton = screen.getByTestId(
      "play-collection-button",
    ) as HTMLButtonElement;
    await waitFor(() => expect(collectionButton.disabled).toBe(false));

    const playBuiltButton = await screen.findByTestId("play-built-deck-button");
    fireEvent.click(playBuiltButton);

    await waitFor(() =>
      expect(screen.getByTestId("game-board-stub")).toBeTruthy(),
    );
    expect(screen.queryByTestId("collection-error")).toBeNull();
  });

  it("starts a match with a saved starter deck after disconnecting a wallet", async () => {
    setBuiltDeck({ definitionIds: STARTER_DECK_IDS });
    mockUsePrivy.mockReturnValue({
      authenticated: true,
      user: { wallet: { address: "0xabc123" } },
      login: vi.fn(),
    });
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          owner: "0xabc123",
          contentVersion: "0.3.0",
          instances: [],
          definitions: [],
          dropped: [],
          pending: 0,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const { rerender } = render(<Home />);
    const collectionButton = screen.getByTestId(
      "play-collection-button",
    ) as HTMLButtonElement;
    await waitFor(() => expect(collectionButton.disabled).toBe(false));

    act(() => {
      mockUsePrivy.mockReturnValue({
        authenticated: false,
        user: null,
        login: vi.fn(),
      });
    });
    rerender(<Home />);

    const playBuiltButton = await screen.findByTestId("play-built-deck-button");
    fireEvent.click(playBuiltButton);

    await waitFor(() =>
      expect(screen.getByTestId("game-board-stub")).toBeTruthy(),
    );
    expect(screen.queryByTestId("collection-error")).toBeNull();
  });
});
