import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { clearBuiltDeck } from "@/lib/deckStore";
import Home from "../page";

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
});
