import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { handleLeaderboardRequest } from "../handler";

interface RecordedCall {
  url: string;
  init: RequestInit;
}

/** Builds a real `@supabase/supabase-js` client wired to a fake `fetch`
 * (the SDK's own `{ global: { fetch } }` injection point) so this test
 * exercises the handler's real PostgREST query-building (`.select`/
 * `.order`/`.range`) against a fake transport, never a real Postgres
 * connection or the SDK's internals. */
function fakeSupabaseClient(
  respond: (call: RecordedCall) => Response | Promise<Response>,
) {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const call = { url, init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;

  const client = createClient("https://fake-project.supabase.co", "anon-key", {
    global: { fetch: fetchImpl },
  });
  return { client, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Content-Range": `0-${Array.isArray(body) ? body.length - 1 : 0}/*`,
    },
  });
}

function req(url: string): NextRequest {
  return new NextRequest(new URL(url, "http://test"));
}

/** This `@supabase/supabase-js` version encodes `.range(from, to)` as
 * `?offset=<from>&limit=<to - from + 1>` query params (verified against
 * the installed 2.116.x — not a `Range` header, which some other
 * PostgREST client versions use instead). */
function paginationParams(call: RecordedCall): {
  offset: string | null;
  limit: string | null;
} {
  const url = new URL(call.url);
  return {
    offset: url.searchParams.get("offset"),
    limit: url.searchParams.get("limit"),
  };
}

describe("GET /api/leaderboard handler", () => {
  it("queries gom_leaderboard ordered by rank, with default pagination, and sets a 30s cache header", async () => {
    const rows = [
      { player_id: "p1", wins: 5, losses: 1, draws: 0, rank: 1 },
      { player_id: "p2", wins: 3, losses: 2, draws: 1, rank: 2 },
    ];
    const { client, calls } = fakeSupabaseClient(() => jsonResponse(rows));

    const response = await handleLeaderboardRequest(
      req("http://test/api/leaderboard"),
      { supabase: client },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=30, s-maxage=30",
    );
    const body = await response.json();
    expect(body).toEqual({
      entries: [
        { playerId: "p1", wins: 5, losses: 1, draws: 0, rank: 1 },
        { playerId: "p2", wins: 3, losses: 2, draws: 1, rank: 2 },
      ],
      limit: 50,
      offset: 0,
      hasMore: false,
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/rest/v1/gom_leaderboard");
    expect(url.searchParams.get("select")).toBe(
      "player_id,wins,losses,draws,rank",
    );
    expect(url.searchParams.get("order")).toBe("rank.asc");
    expect(paginationParams(calls[0]!)).toEqual({ offset: "0", limit: "50" });
  });

  it("clamps limit to MAX_LIMIT (100) and honors offset", async () => {
    const { client, calls } = fakeSupabaseClient(() => jsonResponse([]));

    await handleLeaderboardRequest(
      req("http://test/api/leaderboard?limit=500&offset=20"),
      { supabase: client },
    );

    expect(paginationParams(calls[0]!)).toEqual({ offset: "20", limit: "100" });
  });

  it("falls back to defaults for invalid limit/offset query params", async () => {
    const { client, calls } = fakeSupabaseClient(() => jsonResponse([]));

    const response = await handleLeaderboardRequest(
      req("http://test/api/leaderboard?limit=not-a-number&offset=-5"),
      { supabase: client },
    );
    const body = await response.json();

    expect(body.limit).toBe(50);
    expect(body.offset).toBe(0);
    expect(paginationParams(calls[0]!)).toEqual({ offset: "0", limit: "50" });
  });

  it("finding 15: returns a generic 502 with a stable code, never the raw query error message, when the query fails (e.g. RLS denies it)", async () => {
    const { client } = fakeSupabaseClient(() =>
      jsonResponse(
        {
          message:
            "permission denied for view gom_leaderboard (schema internals, column list, etc.)",
          code: "42501",
        },
        403,
      ),
    );

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await handleLeaderboardRequest(
      req("http://test/api/leaderboard"),
      { supabase: client },
    );
    errorSpy.mockRestore();

    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body).toEqual({
      error: "Failed to load leaderboard",
      code: "LEADERBOARD_QUERY_FAILED",
    });
    expect(JSON.stringify(body)).not.toContain("permission denied");
    expect(JSON.stringify(body)).not.toContain("schema internals");
  });

  it("finding 15: clamps offset to a maximum (10,000) rather than passing an unbounded value through to PostgREST", async () => {
    const { client, calls } = fakeSupabaseClient(() => jsonResponse([]));

    const response = await handleLeaderboardRequest(
      req("http://test/api/leaderboard?offset=99999999"),
      { supabase: client },
    );
    const body = await response.json();

    expect(body.offset).toBe(10_000);
    expect(paginationParams(calls[0]!)).toEqual({
      offset: "10000",
      limit: "50",
    });
  });

  it("finding 15: hasMore is true when a full page came back, false on a short/empty page", async () => {
    const fullPage = Array.from({ length: 50 }, (_, i) => ({
      player_id: `p${i}`,
      wins: 1,
      losses: 0,
      draws: 0,
      rank: i + 1,
    }));
    const { client: fullClient } = fakeSupabaseClient(() =>
      jsonResponse(fullPage),
    );
    const full = await handleLeaderboardRequest(
      req("http://test/api/leaderboard"),
      { supabase: fullClient },
    );
    expect((await full.json()).hasMore).toBe(true);

    const { client: shortClient } = fakeSupabaseClient(() =>
      jsonResponse(fullPage.slice(0, 3)),
    );
    const short = await handleLeaderboardRequest(
      req("http://test/api/leaderboard"),
      { supabase: shortClient },
    );
    expect((await short.json()).hasMore).toBe(false);
  });

  it("returns an empty entries array when the view has no rows", async () => {
    const { client } = fakeSupabaseClient(() => jsonResponse([]));

    const response = await handleLeaderboardRequest(
      req("http://test/api/leaderboard"),
      { supabase: client },
    );
    const body = await response.json();
    expect(body.entries).toEqual([]);
  });
});
