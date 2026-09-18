import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LeaderboardResponse } from "@/app/api/leaderboard/handler";
import LeaderboardPage from "../page";

const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

function entry(
  playerId: string,
  rank: number,
): LeaderboardResponse["entries"][number] {
  return { playerId, wins: 3, losses: 1, draws: 0, rank };
}

function page(
  entries: LeaderboardResponse["entries"],
  hasMore: boolean,
  offset = 0,
): LeaderboardResponse {
  return { entries, limit: 50, offset, hasMore };
}

/**
 * Finding 4/15: labeled "Wins and losses (unranked)", paginated with
 * simple Prev/Next, and a generic error message on a failed fetch (never
 * the underlying error text — the API itself already stopped sending
 * that, per the handler's own tests; this covers the client not
 * inventing its own leak either).
 */
describe("LeaderboardPage", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('is labeled "Wins and losses (unranked)", not a ranked leaderboard', async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(page([entry("p1", 1)], false)), {
          status: 200,
        }),
      ),
    );

    render(<LeaderboardPage />);
    await waitFor(() =>
      expect(screen.getByText("Wins and losses (unranked)")).toBeTruthy(),
    );
  });

  it("shows no pagination controls at all when there's only one page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(page([entry("p1", 1)], false)), {
          status: 200,
        }),
      ),
    );

    render(<LeaderboardPage />);
    await waitFor(() => screen.getByTestId("leaderboard-table"));

    expect(screen.queryByTestId("leaderboard-prev")).toBeNull();
    expect(screen.queryByTestId("leaderboard-next")).toBeNull();
  });

  it("on the first page with more results, Prev is disabled and Next is enabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(page([entry("p1", 1)], true)), {
          status: 200,
        }),
      ),
    );

    render(<LeaderboardPage />);
    await waitFor(() => screen.getByTestId("leaderboard-next"));

    expect(
      (screen.getByTestId("leaderboard-prev") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId("leaderboard-next") as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("clicking Next requests the next offset and re-enables Prev", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(page([entry("p1", 1)], true)), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(page([entry("p2", 51)], false, 50)), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<LeaderboardPage />);
    await waitFor(() => screen.getByTestId("leaderboard-next"));

    const nextButton = screen.getByTestId("leaderboard-next");
    expect((nextButton as HTMLButtonElement).disabled).toBe(false);
    nextButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    await waitFor(() => {
      const calledUrl = fetchMock.mock.calls[1]?.[0] as string;
      expect(calledUrl).toContain("offset=50");
    });
    await waitFor(() =>
      expect(
        (screen.getByTestId("leaderboard-prev") as HTMLButtonElement).disabled,
      ).toBe(false),
    );
  });

  it("shows a generic error message on a failed fetch, never raw error text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("nope", { status: 502 })),
    );

    render(<LeaderboardPage />);
    await waitFor(() => screen.getByTestId("leaderboard-error"));
    expect(screen.getByTestId("leaderboard-error").textContent).toBe(
      "Something went wrong loading the leaderboard.",
    );
  });
});
