import { describe, expect, it, vi } from "vitest";
import {
  createSupabaseWriter,
  isTerminalFailure,
  isTerminalHttpStatus,
  supabaseWriterConfigFromEnv,
  type FlushResult,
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

function asFailure(result: FlushResult): Extract<FlushResult, { ok: false }> {
  if (result.ok) throw new Error("expected a failure result");
  return result;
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

  it("inserts matches (complete:false), then events, then commands, then PATCHes complete:true — each insert with ignore-duplicates + the service role key", async () => {
    const { fn, calls } = fakeFetch(() => new Response(null, { status: 201 }));
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
    });

    const result = await writer.flushMatch(RECORD, events, commands);

    expect(result).toEqual({ ok: true });
    expect(calls).toHaveLength(4);
    expect(calls.map((c) => c.url)).toEqual([
      "https://proj.supabase.co/rest/v1/gom_matches",
      "https://proj.supabase.co/rest/v1/gom_match_events",
      "https://proj.supabase.co/rest/v1/gom_match_commands",
      "https://proj.supabase.co/rest/v1/gom_matches?match_id=eq.m1",
    ]);
    for (const call of calls.slice(0, 3)) {
      const headers = new Headers(call.init.headers);
      expect(headers.get("apikey")).toBe("srk");
      expect(headers.get("Authorization")).toBe("Bearer srk");
      expect(headers.get("Prefer")).toContain("resolution=ignore-duplicates");
      expect(call.init.method).toBe("POST");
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
        complete: false,
      },
    ]);

    // Finding 6: the final PATCH flips complete:true, addressed by
    // match_id, and never uses ignore-duplicates (it's a plain update).
    const finalCall = calls[3]!;
    expect(finalCall.init.method).toBe("PATCH");
    const finalHeaders = new Headers(finalCall.init.headers);
    expect(finalHeaders.get("Prefer")).toBe("return=minimal");
    expect(JSON.parse(finalCall.init.body as string)).toEqual({
      complete: true,
    });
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

    // 1 matches call + 3 event chunks (2, 2, 1) + 0 command calls (empty)
    // + 1 final complete PATCH.
    expect(calls).toHaveLength(5);
    const eventCalls = calls.slice(1, 4);
    expect(
      eventCalls.map((c) => JSON.parse(c.init.body as string).length),
    ).toEqual([2, 2, 1]);
  });

  it("stops and reports a sanitized failure on a non-2xx response, without attempting later tables", async () => {
    const { fn, calls } = fakeFetch(
      () => new Response("nope", { status: 500 }),
    );
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
    });

    const result = asFailure(await writer.flushMatch(RECORD, events, commands));
    expect(result.kind).toBe("http");
    expect(result.status).toBe(500);
    expect(result.table).toBe("gom_matches");
    // Only the matches call was attempted — events/commands/complete
    // never sent once the match row insert itself failed.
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

    const result = asFailure(await writer.flushMatch(RECORD, events, commands));
    expect(result.table).toBe("gom_match_events");
    expect(calls).toHaveLength(2); // matches (ok), events (failed) — commands/complete never attempted
  });

  it("finding 6: a failure on the final complete-PATCH leaves matches/events/commands already inserted but reports failure (a retry re-runs the idempotent inserts and retries the PATCH)", async () => {
    let call = 0;
    const { fn, calls } = fakeFetch(() => {
      call += 1;
      // matches, events, commands all succeed; the trailing PATCH fails.
      return call <= 3
        ? new Response(null, { status: 201 })
        : new Response('{"code":"PGRST000","message":"upstream timeout"}', {
            status: 504,
          });
    });
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
    });

    const result = asFailure(await writer.flushMatch(RECORD, events, commands));
    expect(result.table).toBe("gom_matches");
    expect(result.kind).toBe("http");
    expect(result.status).toBe(504);
    expect(calls).toHaveLength(4);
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

    const result = asFailure(await writer.flushMatch(RECORD, [], []));
    expect(result.kind).toBe("network");
    expect(result.error.code).toBe("NETWORK_ERROR");
    expect(result.error.message).toContain("DNS lookup failed");
  });

  // --- Finding 2: PostgREST error bodies never leak details/hint/row ---

  it("finding 2: a 400 body with details/hint/row data never surfaces beyond a sanitized {code, message}", async () => {
    const dangerousBody = JSON.stringify({
      code: "23514",
      message: "new row violates check constraint",
      details:
        'Failing row contains (m1, ["p1-real-wallet", "p2-real-wallet"], [...deck ids...]).',
      hint: "check gom_matches_winner_is_a_player",
    });
    const { fn } = fakeFetch(
      () => new Response(dangerousBody, { status: 400 }),
    );
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = asFailure(await writer.flushMatch(RECORD, [], []));
    errorSpy.mockRestore();

    expect(result.error).toEqual({
      code: "23514",
      message: "new row violates check constraint",
    });
    // The dangerous fields never appear anywhere in the result at all.
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("real-wallet");
    expect(serialized).not.toContain("Failing row");
    expect(serialized).not.toContain("hint");
    expect(serialized).not.toContain("details");
  });

  it("finding 2: a non-JSON error body degrades to a generic sanitized error, never the raw text", async () => {
    const { fn } = fakeFetch(
      () => new Response("<html>502 Bad Gateway</html>", { status: 502 }),
    );
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
    });

    const result = asFailure(await writer.flushMatch(RECORD, [], []));
    expect(result.error.code).toBe("UNPARSEABLE_ERROR_BODY");
    expect(JSON.stringify(result)).not.toContain("Bad Gateway");
  });

  it("finding 2: truncates an oversized code/message rather than letting an attacker-controlled body grow the log line unbounded", async () => {
    const longMessage = "x".repeat(5000);
    const body = JSON.stringify({ code: "23514", message: longMessage });
    const { fn } = fakeFetch(() => new Response(body, { status: 400 }));
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
    });

    const result = asFailure(await writer.flushMatch(RECORD, [], []));
    expect(result.error.message.length).toBeLessThan(400);
  });

  // --- Finding 9: fetch timeout -----------------------------------------

  it("finding 9: passes AbortSignal.timeout(timeoutMs) on every request, defaulting to 10s", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    const { fn } = fakeFetch(() => new Response(null, { status: 201 }));
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
    });

    await writer.flushMatch(RECORD, [], []);
    expect(spy).toHaveBeenCalledWith(10_000);
    spy.mockRestore();
  });

  it("finding 9: honors a configured timeoutMs", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    const { fn } = fakeFetch(() => new Response(null, { status: 201 }));
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn,
      timeoutMs: 2_500,
    });

    await writer.flushMatch(RECORD, [], []);
    expect(spy).toHaveBeenCalledWith(2_500);
    spy.mockRestore();
  });

  it("finding 9: an aborted (timed-out) request reports a network failure rather than hanging or throwing", async () => {
    const fn = vi.fn(async () => {
      throw new DOMException("signal timed out", "TimeoutError");
    });
    const writer = createSupabaseWriter({
      url: "https://proj.supabase.co",
      serviceRoleKey: "srk",
      fetchImpl: fn as unknown as typeof fetch,
    });

    const result = asFailure(await writer.flushMatch(RECORD, [], []));
    expect(result.kind).toBe("network");
    expect(result.error.code).toBe("NETWORK_ERROR");
  });
});

// --- Finding 1: terminal-vs-transient classification ---------------------

describe("isTerminalHttpStatus", () => {
  it("treats every 4xx as terminal except 408 and 429", () => {
    expect(isTerminalHttpStatus(400)).toBe(true);
    expect(isTerminalHttpStatus(404)).toBe(true);
    expect(isTerminalHttpStatus(409)).toBe(true);
    expect(isTerminalHttpStatus(422)).toBe(true);
    expect(isTerminalHttpStatus(408)).toBe(false);
    expect(isTerminalHttpStatus(429)).toBe(false);
  });

  it("treats 2xx/3xx/5xx as non-terminal (only 4xx can be terminal)", () => {
    expect(isTerminalHttpStatus(200)).toBe(false);
    expect(isTerminalHttpStatus(301)).toBe(false);
    expect(isTerminalHttpStatus(500)).toBe(false);
    expect(isTerminalHttpStatus(503)).toBe(false);
  });
});

describe("isTerminalFailure", () => {
  it("a network failure is never terminal on its own", () => {
    expect(
      isTerminalFailure({
        ok: false,
        kind: "network",
        table: "gom_matches",
        error: { code: "NETWORK_ERROR", message: "boom" },
      }),
    ).toBe(false);
  });

  it("an HTTP 400 (e.g. a Postgres 23514 check-constraint violation) is terminal", () => {
    expect(
      isTerminalFailure({
        ok: false,
        kind: "http",
        status: 400,
        table: "gom_matches",
        error: { code: "23514", message: "check constraint violated" },
      }),
    ).toBe(true);
  });

  it("an HTTP 429/500/503 is not terminal", () => {
    for (const status of [429, 500, 503]) {
      expect(
        isTerminalFailure({
          ok: false,
          kind: "http",
          status,
          table: "gom_matches",
          error: { code: "X", message: "x" },
        }),
      ).toBe(false);
    }
  });
});
