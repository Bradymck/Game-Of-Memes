import { runInDurableObject } from "cloudflare:test";
import { hashState, replay, type CreateMatchInput } from "@gom/engine";
import type { ServerMessage } from "@gom/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildContentRegistry,
  getContentSource,
} from "../src/content/registry";
import type { MatchMeta } from "../src/durable/MatchRoom";
import {
  nextMessage,
  openMatchSocketOrThrow,
  setUpReadyMatch,
  testEnv,
} from "./helpers";

type EventsMsg = Extract<ServerMessage, { type: "events" }>;
type WelcomeMsg = Extract<ServerMessage, { type: "welcome" }>;

function send(ws: WebSocket, body: unknown): void {
  ws.send(JSON.stringify(body));
}

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fake `fetch` standing in for PostgREST, recording every call. Each
 * entry in `scriptedResults` is consumed once per call, in order; once
 * exhausted, every further call gets `defaultResult`. Defaults to "every
 * call succeeds with 201" (PostgREST's real response to an insert with
 * `Prefer: return=minimal`). */
function makeFakeFetch(scriptedResults: Array<"ok" | "fail"> = []) {
  const calls: RecordedCall[] = [];
  let i = 0;
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    calls.push({
      url,
      method: init?.method ?? "GET",
      headers,
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    });
    const outcome = scriptedResults[i] ?? "ok";
    i += 1;
    if (outcome === "fail") {
      return new Response("boom", { status: 500 });
    }
    return new Response(null, { status: 201 });
  });
  return { fn, calls };
}

/** Drives a fresh ready match to completion via the simplest legal
 * command that ends a match in any phase: `Concede` (legal from mulligan
 * onward — see `checkConcede`). Exercises the real lobby -> WebSocket ->
 * `applyCommand` -> `MatchEnded` -> flush-trigger path exactly as a real
 * client would, rather than reaching into DO internals to fabricate a
 * gameOver state. */
async function playToConcede(): Promise<{
  matchId: string;
  loserId: string;
  winnerId: string;
}> {
  const { matchId, ticketP1, ticketP2, identityTokenP1, identityTokenP2 } =
    await setUpReadyMatch(["p1", "p2"]);

  const { ws: wsP1 } = await openMatchSocketOrThrow({
    matchId,
    identityToken: identityTokenP1,
    ticketToken: ticketP1,
  });
  await nextMessage<WelcomeMsg>(wsP1);
  const { ws: wsP2 } = await openMatchSocketOrThrow({
    matchId,
    identityToken: identityTokenP2,
    ticketToken: ticketP2,
  });
  await nextMessage<WelcomeMsg>(wsP2);

  send(wsP1, {
    v: 1,
    clientSeq: 0,
    matchId,
    command: { type: "Concede", playerId: "p1" },
  });

  const eventsP1 = await nextMessage<EventsMsg>(wsP1);
  expect(eventsP1.events.some((e) => e.type === "MatchEnded")).toBe(true);

  return { matchId, loserId: "p1", winnerId: "p2" };
}

async function getStub(matchId: string) {
  return testEnv.MATCH_ROOM.get(testEnv.MATCH_ROOM.idFromName(matchId));
}

interface StorageSnapshot {
  meta: MatchMeta;
  events: Array<{ serverSeq: number; playerVisibility: string; json: string }>;
  commands: Array<{ cmdSeq: number; playerId: string | null; json: string }>;
  flushStatus: { flushedAt: number } | null;
  flushRetryAt: number | null;
  finalStateHash: string;
}

async function readStorage(matchId: string): Promise<StorageSnapshot> {
  const stub = await getStub(matchId);
  return runInDurableObject(stub, async (_instance, state) => {
    const kv = state.storage.kv;
    const meta = kv.get<MatchMeta>("meta")!;
    const matchState = kv.get("matchState")!;
    const events = state.storage.sql
      .exec<{ serverSeq: number; playerVisibility: string; json: string }>(
        "SELECT serverSeq, playerVisibility, json FROM events ORDER BY serverSeq ASC",
      )
      .toArray();
    const commands = state.storage.sql
      .exec<{ cmdSeq: number; playerId: string | null; json: string }>(
        "SELECT cmdSeq, playerId, json FROM commands ORDER BY cmdSeq ASC",
      )
      .toArray();
    const flushStatus = kv.get<{ flushedAt: number }>("flushStatus") ?? null;
    const timers = kv.get<{ flushRetryAt: number | null }>("timers");
    return {
      meta,
      events,
      commands,
      flushStatus,
      flushRetryAt: timers?.flushRetryAt ?? null,
      finalStateHash: hashState(matchState),
    };
  });
}

/** Calls the DO's private `attemptFlush()` directly — the same white-box
 * pattern `serverSeq.test.ts`/`alarms.test.ts` already use for
 * `MatchRoom` internals not otherwise reachable from outside the class. */
async function triggerFlush(matchId: string): Promise<void> {
  const stub = await getStub(matchId);
  await runInDurableObject(stub, async (instance) => {
    await (
      instance as unknown as { attemptFlush(): Promise<void> }
    ).attemptFlush();
  });
}

/**
 * `playToConcede()`'s own `MatchEnded` broadcast already triggers a REAL
 * `attemptFlush()` via `ctx.waitUntil` — with no Supabase env configured
 * at that point (this suite's shared `TEST_BINDINGS` deliberately never
 * sets it, so every OTHER test file exercises the "unconfigured" no-op
 * path for free). That first, automatic attempt runs the no-op writer and
 * marks `flushStatus` flushed (by design — see `supabaseWriter.ts`'s doc
 * comment: "unconfigured" must behave like "already handled", never
 * "retry forever"). Tests below that want to observe a CONTROLLED flush
 * (real fake-fetch config, a scripted failure, etc.) reset that bookkeeping
 * first — a white-box reset, same category as `alarms.test.ts` directly
 * mutating `timers` to force a specific scenario.
 */
async function resetFlushState(matchId: string): Promise<void> {
  const stub = await getStub(matchId);
  await runInDurableObject(stub, async (_instance, state) => {
    const kv = state.storage.kv;
    kv.delete("flushStatus");
    kv.delete("flushAttempts");
    kv.delete("matchEndedAt");
    const timers = kv.get<{ flushRetryAt: number | null }>("timers");
    if (timers) {
      timers.flushRetryAt = null;
      kv.put("timers", timers);
    }
  });
}

describe("Phase 6 persistence", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (testEnv as unknown as Record<string, unknown>).SUPABASE_URL;
    delete (testEnv as unknown as Record<string, unknown>)
      .SUPABASE_SERVICE_ROLE_KEY;
  });

  it("flushes exactly one matches row, every event row, and every command row, in that order", async () => {
    const { matchId } = await playToConcede();
    await resetFlushState(matchId); // undo the automatic no-op flush (see doc comment)
    const before = await readStorage(matchId);
    expect(before.flushStatus).toBeNull();

    const { fn, calls } = makeFakeFetch();
    vi.stubGlobal("fetch", fn);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });

    await triggerFlush(matchId);

    // 3 requests: gom_matches (1 row), gom_match_events (N rows, one
    // chunk), gom_match_commands (1 row — the single Concede command).
    expect(calls).toHaveLength(3);
    expect(calls[0]!.url).toBe(
      "https://fake-project.supabase.co/rest/v1/gom_matches",
    );
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.headers["prefer"]).toContain(
      "resolution=ignore-duplicates",
    );
    expect(calls[0]!.headers["apikey"]).toBe("test-service-role-key");
    const matchBody = calls[0]!.body as Record<string, unknown>[];
    expect(matchBody).toHaveLength(1);
    expect(matchBody[0]!.match_id).toBe(matchId);
    expect(matchBody[0]!.winner_id).toBe("p2");
    expect(matchBody[0]!.end_reason).toBe("concede");
    expect(matchBody[0]!.final_state_hash).toBe(before.finalStateHash);

    expect(calls[1]!.url).toBe(
      "https://fake-project.supabase.co/rest/v1/gom_match_events",
    );
    const eventsBody = calls[1]!.body as Record<string, unknown>[];
    expect(eventsBody).toHaveLength(before.events.length);
    expect(eventsBody.length).toBeGreaterThan(0);

    expect(calls[2]!.url).toBe(
      "https://fake-project.supabase.co/rest/v1/gom_match_commands",
    );
    const commandsBody = calls[2]!.body as Record<string, unknown>[];
    // Exactly one applied command in this scenario: p1's Concede.
    expect(commandsBody).toHaveLength(1);
    expect(commandsBody[0]!.player_id).toBe("p1");
    expect((commandsBody[0]!.command as { type: string }).type).toBe("Concede");

    const after = await readStorage(matchId);
    expect(after.flushStatus?.flushedAt).toBeGreaterThan(0);
  });

  it("a second flush attempt (a duplicate MatchEnded / racing waitUntil) makes no network calls at all", async () => {
    const { matchId } = await playToConcede();
    await resetFlushState(matchId);

    const { fn, calls } = makeFakeFetch();
    vi.stubGlobal("fetch", fn);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });

    await triggerFlush(matchId);
    expect(calls).toHaveLength(3);

    await triggerFlush(matchId); // simulates a second MatchEnded / a stale alarm racing a waitUntil
    expect(calls).toHaveLength(3); // no new calls — the flushStatus guard short-circuits before any fetch
  });

  it("a failed flush schedules a retry (flushRetryAt set, not marked flushed); a later successful attempt clears it", async () => {
    const { matchId } = await playToConcede();
    await resetFlushState(matchId);

    const { fn: failingFetch } = makeFakeFetch(["fail"]);
    vi.stubGlobal("fetch", failingFetch);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });

    await triggerFlush(matchId);
    const afterFailure = await readStorage(matchId);
    expect(afterFailure.flushStatus).toBeNull();
    expect(afterFailure.flushRetryAt).not.toBeNull();
    expect(afterFailure.flushRetryAt!).toBeGreaterThan(Date.now());

    vi.unstubAllGlobals();
    const { fn: succeedingFetch, calls } = makeFakeFetch();
    vi.stubGlobal("fetch", succeedingFetch);

    await triggerFlush(matchId);
    expect(calls).toHaveLength(3);
    const afterSuccess = await readStorage(matchId);
    expect(afterSuccess.flushStatus?.flushedAt).toBeGreaterThan(0);
    expect(afterSuccess.flushRetryAt).toBeNull();
  });

  it("no-ops gracefully (no fetch at all) when SUPABASE_URL is unset — the default for every other test in this suite", async () => {
    const { matchId } = await playToConcede();

    const { fn, calls } = makeFakeFetch();
    vi.stubGlobal("fetch", fn);
    // Deliberately NOT setting SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY —
    // this is the state every other test file in this suite runs in.

    await triggerFlush(matchId);
    expect(calls).toHaveLength(0);

    const after = await readStorage(matchId);
    // Marked flushed anyway (`{ok:true, skipped:true}`) — persistence
    // being unconfigured must never leave a match retrying forever.
    expect(after.flushStatus?.flushedAt).toBeGreaterThan(0);
  });

  it("replay guarantee: replaying the persisted command log from the persisted match meta reproduces final_state_hash", async () => {
    const { matchId } = await playToConcede();
    const snapshot = await readStorage(matchId);

    const createMatchInput: CreateMatchInput = {
      matchId: snapshot.meta.matchId,
      seed: snapshot.meta.seed,
      contentVersion: snapshot.meta.contentVersion,
      players: [
        {
          id: snapshot.meta.playerIds[0],
          deck: snapshot.meta.deckSnapshot[snapshot.meta.playerIds[0]]!,
        },
        {
          id: snapshot.meta.playerIds[1],
          deck: snapshot.meta.deckSnapshot[snapshot.meta.playerIds[1]]!,
        },
      ],
    };

    const source = getContentSource(testEnv);
    const ctx = { content: buildContentRegistry(source) };
    const commands = snapshot.commands.map((row) => JSON.parse(row.json));

    const result = replay(createMatchInput, commands, ctx);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.hash).toBe(snapshot.finalStateHash);
    }
  });
});
