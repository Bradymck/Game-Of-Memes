import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STARTER_SET } from "@gom/content";

const mockUsePrivy = vi.fn();
vi.mock("@privy-io/react-auth", () => ({
  usePrivy: () => mockUsePrivy(),
}));

// Imported AFTER the mock (vitest hoists `vi.mock` above imports anyway,
// but this keeps the file's real read order honest).
import { useCollection } from "@/lib/useCollection";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

describe("useCollection", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockUsePrivy.mockReturnValue({ authenticated: false, user: null });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("stays empty and unauthenticated with no wallet connected", () => {
    const { result } = renderHook(() => useCollection());
    expect(result.current.instances).toEqual([]);
    expect(result.current.definitions).toEqual([]);
    expect(result.current.contentVersion).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("fetches /api/collection?owner=<address> once a wallet is connected", async () => {
    mockUsePrivy.mockReturnValue({
      authenticated: true,
      user: { wallet: { address: "0xabc123" } },
    });
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        owner: "0xabc123",
        contentVersion: "0.3.0",
        instances: [
          {
            contractAddress: "0xContract",
            chainId: 8453,
            tokenId: "1",
            definitionId: "based-kids/common-generic",
            contentVersion: "0.3.0",
          },
        ],
        definitions: [
          {
            id: "based-kids/common-generic",
            name: "Based Kids (Common)",
            type: "Spell",
            manaCost: 1,
            keywords: [],
            effects: [],
            rarity: "Common",
            metadata: {
              image: "/api/card-image?id=based-kids%2Fcommon-generic",
              ticker: "$BASEDKIDS",
            },
          },
        ],
        dropped: [],
        pending: 0,
        cached: false,
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = renderHook(() => useCollection());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(fetchMock).toHaveBeenCalledWith("/api/collection?owner=0xabc123");
    expect(result.current.instances).toHaveLength(1);
    expect(result.current.definitions).toHaveLength(1);
    expect(result.current.contentVersion).toBe("0.3.0");
    expect(result.current.pending).toBe(0);
    expect(result.current.error).toBeNull();
    expect(result.current.registry.has("based-kids/common-generic")).toBe(true);
  });

  it("surfaces an error from a non-ok response without throwing", async () => {
    mockUsePrivy.mockReturnValue({
      authenticated: true,
      user: { wallet: { address: "0xdead" } },
    });
    global.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(
          { error: "WIELD_API_KEY not configured" },
          { status: 500 },
        ),
      ) as unknown as typeof fetch;

    const { result } = renderHook(() => useCollection());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe("WIELD_API_KEY not configured");
    expect(result.current.instances).toEqual([]);
  });

  it("resets to empty when the wallet disconnects", async () => {
    mockUsePrivy.mockReturnValue({
      authenticated: true,
      user: { wallet: { address: "0xabc123" } },
    });
    global.fetch = vi.fn().mockResolvedValue(
      jsonResponse({
        instances: [],
        definitions: [],
        contentVersion: "0.3.0",
        dropped: [],
        pending: 0,
      }),
    ) as unknown as typeof fetch;

    const { result, rerender } = renderHook(() => useCollection());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.contentVersion).toBe("0.3.0");

    act(() => {
      mockUsePrivy.mockReturnValue({ authenticated: false, user: null });
    });
    rerender();

    expect(result.current.contentVersion).toBeNull();
    expect(result.current.instances).toEqual([]);
  });

  it("resets loading to false when the wallet disconnects mid-fetch", async () => {
    mockUsePrivy.mockReturnValue({
      authenticated: true,
      user: { wallet: { address: "0xabc123" } },
    });

    let resolveFetch!: (res: Response) => void;
    const pendingFetch = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    global.fetch = vi.fn().mockReturnValue(pendingFetch) as unknown as typeof fetch;

    const { result, rerender } = renderHook(() => useCollection());
    await waitFor(() => expect(result.current.loading).toBe(true));

    act(() => {
      mockUsePrivy.mockReturnValue({ authenticated: false, user: null });
    });
    rerender();

    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.instances).toEqual([]);

    // Settling the stale in-flight request afterward must keep loading false
    // and must not repopulate the disconnected wallet's state.
    await act(async () => {
      resolveFetch(
        jsonResponse({
          instances: [],
          definitions: [],
          contentVersion: "0.3.0",
          dropped: [],
          pending: 0,
        }),
      );
      await pendingFetch;
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.contentVersion).toBeNull();
  });

  it("includes STARTER_SET in registry for guests, after a failed fetch, and after disconnect", async () => {
    // 1. Guest (no wallet connected)
    const { result, rerender } = renderHook(() => useCollection());
    for (const starter of STARTER_SET) {
      expect(result.current.registry.has(starter.id)).toBe(true);
    }

    // 2. Failed /api/collection request
    mockUsePrivy.mockReturnValue({
      authenticated: true,
      user: { wallet: { address: "0xdead" } },
    });
    global.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ error: "WIELD_API_KEY not configured" }, { status: 500 }),
      ) as unknown as typeof fetch;
    rerender();
    await waitFor(() => expect(result.current.error).not.toBeNull());
    for (const starter of STARTER_SET) {
      expect(result.current.registry.has(starter.id)).toBe(true);
    }

    // 3. Connected with owned card, then disconnected
    mockUsePrivy.mockReturnValue({
      authenticated: true,
      user: { wallet: { address: "0xabc123" } },
    });
    global.fetch = vi.fn().mockResolvedValue(
      jsonResponse({
        owner: "0xabc123",
        contentVersion: "0.3.0",
        instances: [
          {
            contractAddress: "0xContract",
            chainId: 8453,
            tokenId: "1",
            definitionId: "based-kids/common-generic",
            contentVersion: "0.3.0",
          },
        ],
        definitions: [
          {
            id: "based-kids/common-generic",
            name: "Based Kids (Common)",
            type: "Spell",
            manaCost: 1,
            keywords: [],
            effects: [],
            rarity: "Common",
            metadata: {
              image: "/api/card-image?id=based-kids%2Fcommon-generic",
              ticker: "$BASEDKIDS",
            },
          },
        ],
        dropped: [],
        pending: 0,
      }),
    ) as unknown as typeof fetch;
    rerender();
    await waitFor(() =>
      expect(result.current.registry.has("based-kids/common-generic")).toBe(
        true,
      ),
    );

    act(() => {
      mockUsePrivy.mockReturnValue({ authenticated: false, user: null });
    });
    rerender();

    expect(result.current.registry.has("based-kids/common-generic")).toBe(
      false,
    );
    for (const starter of STARTER_SET) {
      expect(result.current.registry.has(starter.id)).toBe(true);
    }
  });
});
