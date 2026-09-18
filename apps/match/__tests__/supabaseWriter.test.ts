import { describe, expect, it, vi } from "vitest";
import {
  createSupabaseWriter,
  supabaseWriterConfigFromEnv,
  type MatchResultRecord,
  type PersistedCommandRow,
  type PersistedEventRow,
} from "../src/persistence/supabaseWriter";

const RECORD: MatchResultRecord = {
  matchId: "m1",
  contentVersion: "0.3.0",
  seed: "seed-1",
  playerIds: ["p1", "p2"],
  deckSnapshot: { p1: ["a", "b"], p2: ["c", "d"] },
  winnerId: "p2",
  endReason: "concede",
  turnCount: 3,
  commandCount: 1,
  finalStateHash: "deadbeefdeadbeef",
  startedAt: 1_000,
  endedAt: 2_000,
};

function fakeFetch(
  impl: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, init: init ?? {} });
    return impl(url, init ?? {});
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe("supabaseWriterConfigFromEnv", () => {
  it("returns null when either var is missing", () => {
    expect(supabaseWriterConfigFromEnv({})).toBeNull();
    expect(
      supabaseWriterConfigFromEnv({ SUPABASE_URL: "https://x.supabase.co" }),
    ).toBeNull();
    expect(
      supabaseWriterConfigFromEnv({ SUPABASE_SERVICE_ROLE_KEY: "k" }),
    ).toBeNull();
  });

  it("returns a config when both are set", () => {
    const config = supabaseWriterConfigFromEnv({
      SUPABASE_URL: "https://x.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "k",
    });
    expect(config).toEqual({
      url: "https://x.supabase.co",
      serviceRoleKey: "k",
    });
  });
});

describe("createSupabaseWriter(null)", () => {
  it("no-ops and reports skipped, without ever calling fetch", async () => {
    const writer = createSupabaseWriter(null);
    const result = await writer.flushMatch(RECORD, [], []);
    expect(result).toEqual({
      ok: true,
      skipped: true,
      reason: "supabase not configured",
    });
  });
});

describe("createSupabaseWriter with a real config", () => {
  const events: PersistedEventRow[] = [
    {
      serverSeq: 0,
      playerVisibility: "public",
      event: { type: "MatchStarted" },
    },
    {
      serverSeq: 1,
      playerVisibility: "p1",
      event: { type: "CardDrawn", playerId: "p1" },
    },
  ];
  const commands: PersistedCommandRow[] = [
    { cmdSeq: 0, playerId: "p1", command: { type: "Concede", playerId: "p1" } },
  ];

  it("inserts matches, then events, then commands, each with ignore-duplicates + the service role key", async () => {
    const { fn, calls } = fakeFetch(() => new Response(null, { status: 201 }));
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
    });

    const result = await writer.flushMatch(RECORD, events, commands);

    expect(result).toEqual({ ok: true });
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => c.url)).toEqual([
      "https://proj.supabase.co/rest/v1/gom_matches",
      "https://proj.supabase.co/rest/v1/gom_match_events",
      "https://proj.supabase.co/rest/v1/gom_match_commands",
    ]);
    for (const call of calls) {
      const headers = new Headers(call.init.headers);
      expect(headers.get("apikey")).toBe("srk");
      expect(headers.get("Authorization")).toBe("Bearer srk");
      expect(headers.get("Prefer")).toContain("resolution=ignore-duplicates");
    }
    const matchesBody = JSON.parse(calls[0]!.init.body as string);
    expect(matchesBody).toEqual([
      {
        match_id: "m1",
        content_version: "0.3.0",
        seed: "seed-1",
        player_ids: ["p1", "p2"],
        deck_snapshot: { p1: ["a", "b"], p2: ["c", "d"] },
        winner_id: "p2",
        end_reason: "concede",
        turn_count: 3,
        command_count: 1,
        final_state_hash: "deadbeefdeadbeef",
        started_at: new Date(1_000).toISOString(),
        ended_at: new Date(2_000).toISOString(),
      },
    ]);
  });

  it("chunks bulk inserts at the configured chunkSize", async () => {
    const manyEvents: PersistedEventRow[] = Array.from(
      { length: 5 },
      (_, i) => ({
        serverSeq: i,
        playerVisibility: "public",
        event: { type: "TurnStarted", n: i },
      }),
    );
    const { fn, calls } = fakeFetch(() => new Response(null, { status: 201 }));
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
      chunkSize: 2,
    });

    const result = await writer.flushMatch(RECORD, manyEvents, []);
    expect(result).toEqual({ ok: true });

    // 1 matches call + 3 event chunks (2, 2, 1) + 0 command calls (empty).
    expect(calls).toHaveLength(4);
    const eventCalls = calls.slice(1);
    expect(
      eventCalls.map((c) => JSON.parse(c.init.body as string).length),
    ).toEqual([2, 2, 1]);
  });

  it("stops and reports failure on a non-2xx response, without attempting later tables", async () => {
    const { fn, calls } = fakeFetch(
      () => new Response("nope", { status: 500 }),
    );
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
    });

    const result = await writer.flushMatch(RECORD, events, commands);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("gom_matches");
    // Only the matches call was attempted — events/commands never sent
    // once the match row insert itself failed.
    expect(calls).toHaveLength(1);
  });

  it("stops after events on a later failure, having already (idempotently) inserted the match row", async () => {
    let call = 0;
    const { fn, calls } = fakeFetch(() => {
      call += 1;
      return call === 1
        ? new Response(null, { status: 201 })
        : new Response("nope", { status: 503 });
    });
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
    });

    const result = await writer.flushMatch(RECORD, events, commands);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("gom_match_events");
    expect(calls).toHaveLength(2); // matches (ok), events (failed) — commands never attempted
  });

  it("reports a network exception as a failure rather than throwing", async () => {
    const fn = vi.fn(async () => {
      throw new Error("DNS lookup failed");
    });
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn as unknown as typeof fetch,
    });

    const result = await writer.flushMatch(RECORD, [], []);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("network error");
  });
});
