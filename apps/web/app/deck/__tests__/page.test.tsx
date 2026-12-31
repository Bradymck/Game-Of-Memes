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
import { clearBuiltDeck, getBuiltDeck } from "@/lib/deckStore";

const { mockUsePrivy, pushMock } = vi.hoisted(() => ({
  mockUsePrivy: vi.fn(),
  pushMock: vi.fn(),
}));

vi.mock("@privy-io/react-auth", () => ({
  usePrivy: () => mockUsePrivy(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

import DeckBuilderPage from "../page";

function selectStarterCards(count: number) {
  const starterGroup = screen.getByTestId("starter-group");
  const cardButtons = starterGroup.querySelectorAll("button");
  expect(cardButtons.length).toBeGreaterThanOrEqual(count);
  for (let i = 0; i < count; i++) {
    fireEvent.click(cardButtons[i]!);
  }
}

describe("DeckBuilderPage", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    clearBuiltDeck();
    window.sessionStorage.clear();
    pushMock.mockReset();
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

  it("lets a guest without a wallet build and save a 30-card starter deck", () => {
    render(<DeckBuilderPage />);

    selectStarterCards(DEFAULT_RULESET.deckSize);

    const saveButton = screen.getByRole("button", {
      name: /save deck/i,
    }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);

    fireEvent.click(saveButton);

    const saved = getBuiltDeck();
    expect(saved).not.toBeNull();
    expect(saved!.definitionIds).toHaveLength(DEFAULT_RULESET.deckSize);
    expect(pushMock).toHaveBeenCalledWith("/");
  });

  it("still lets a player build and save a starter deck after a failed collection fetch", async () => {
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

    render(<DeckBuilderPage />);
    await waitFor(() =>
      expect(screen.getByText(/WIELD_API_KEY not configured/i)).toBeTruthy(),
    );

    selectStarterCards(DEFAULT_RULESET.deckSize);

    const saveButton = screen.getByRole("button", {
      name: /save deck/i,
    }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    fireEvent.click(saveButton);

    expect(getBuiltDeck()?.definitionIds).toHaveLength(
      DEFAULT_RULESET.deckSize,
    );
    expect(pushMock).toHaveBeenCalledWith("/");
  });

  it("still lets a player build and save a starter deck after disconnecting a wallet", async () => {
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

    const { rerender } = render(<DeckBuilderPage />);
    await waitFor(() =>
      expect(screen.getByTestId("starter-group")).toBeTruthy(),
    );

    act(() => {
      mockUsePrivy.mockReturnValue({
        authenticated: false,
        user: null,
        login: vi.fn(),
      });
    });
    rerender(<DeckBuilderPage />);

    selectStarterCards(DEFAULT_RULESET.deckSize);

    const saveButton = screen.getByRole("button", {
      name: /save deck/i,
    }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    fireEvent.click(saveButton);

    expect(getBuiltDeck()?.definitionIds).toHaveLength(
      DEFAULT_RULESET.deckSize,
    );
    expect(pushMock).toHaveBeenCalledWith("/");
  });
});
