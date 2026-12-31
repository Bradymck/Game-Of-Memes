import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { replay, type CreateMatchInput } from "@gom/engine";
import {
  contentFromStoredSnapshot,
  loadPublishedContent,
  type StoredContentSnapshot,
} from "@gom/content";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatchMeta } from "../src/durable/MatchRoom";
import {
  playToAbort,
  playToConcede,
  playToMulliganTimeoutThenConcede,
  playToTimeout,
  testEnv,
} from "./helpers";

interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type ScriptedOutcome = "ok" | { status: number; body?: unknown };

/** A fake `fetch` standing in for PostgREST, recording every call. Each
 * entry in `scriptedResults` is consumed once per call, in order; once
 * exhausted, every further call gets "ok" (201). A `{status, body}` entry
 * fails that one call with the given status and JSON body (defaulting to
 * a generic scripted-error shape) — used to drive finding 1's terminal-
 * vs-transient classification and finding 2's sanitization. */
function makeFakeFetch(scriptedResults: ScriptedOutcome[] = []) {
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
    if (outcome === "ok") {
      return new Response(null, { status: 201 });
    }
    const body = outcome.body ?? {
      code: "TEST_ERROR",
      message: "scripted failure",
    };
    return new Response(JSON.stringify(body), { status: outcome.status });
  });
  return { fn, calls };
}

async function getStub(matchId: string) {
  return testEnv.MATCH_ROOM.get(testEnv.MATCH_ROOM.idFromName(matchId));
}

type StoredFlushStatus =
  | { state: "pending"; attempts: number }
  | { state: "inflight"; attempts: number; attemptId: string }
  | { state: "succeeded"; flushedAt: number; attempts: number }
  | {
      state: "failed";
      code: string;
      attempts: number;
      /** ROUND-3 FINDING N3: `message` is gone entirely — only an
       * allowlisted `reason` category ever reaches storage now. */
      lastError: { code: string; reason: string };
    };

interface StorageSnapshot {
  meta: MatchMeta;
  events: Array<{ serverSeq: number; playerVisibility: string; json: string }>;
  commands: Array<{ cmdSeq: number; playerId: string | null; json: string }>;
  flushStatus: StoredFlushStatus | null;
  flushRetryAt: number | null;
}

async function readStorage(matchId: string): Promise<StorageSnapshot> {
  const stub = await getStub(matchId);
  return runInDurableObject(stub, async (_instance, state) => {
    const kv = state.storage.kv;
    const meta = kv.get<MatchMeta>("meta")!;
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
    const flushStatus = kv.get<StoredFlushStatus>("flushStatus") ?? null;
    const timers = kv.get<{ flushRetryAt: number | null }>("timers");
    return {
      meta,
      events,
      commands,
      flushStatus,
      flushRetryAt: timers?.flushRetryAt ?? null,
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

/** Finding 1: the DO-internal debug read of flush status. */
async function debugFlushStatus(
  matchId: string,
): Promise<StoredFlushStatus | undefined> {
  const stub = await getStub(matchId);
  return runInDurableObject(stub, async (instance) => {
    return (
      instance as unknown as {
        debugGetFlushStatus(): StoredFlushStatus | undefined;
      }
    ).debugGetFlushStatus();
  });
}

/**
 * `playToConcede()`'s own `MatchEnded` broadcast already triggers a REAL
 * `attemptFlush()` via `ctx.waitUntil` — with no Supabase env configured
 * at that point (this suite's shared `TEST_BINDINGS` deliberately never
 * sets it, so every OTHER test file exercises the "unconfigured" no-op
 * path for free). That first, automatic attempt runs the no-op writer and
 * marks `flushStatus` `succeeded` (skipped) (by design — see
 * `supabaseWriter.ts`'s doc comment: "unconfigured" must behave like
 * "already handled", never "retry forever"). Tests below that want to
 * observe a CONTROLLED flush (real fake-fetch config, a scripted
 * failure, etc.) reset that bookkeeping first — a white-box reset, same
 * category as `alarms.test.ts` directly mutating `timers` to force a
 * specific scenario.
 */
async function resetFlushState(matchId: string): Promise<void> {
  const stub = await getStub(matchId);
  await runInDurableObject(stub, async (_instance, state) => {
    const kv = state.storage.kv;
    kv.delete("flushStatus");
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

  it("flushes exactly one matches row (complete:false), every event row, every command row, then PATCHes complete:true — in that order", async () => {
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

    // 4 requests: gom_matches insert, gom_match_events, gom_match_commands,
    // then the final complete:true PATCH.
    expect(calls).toHaveLength(4);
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
    expect(matchBody[0]!.complete).toBe(false);

    expect(calls[1]!.url).toBe(
      "https://fake-project.supabase.co/rest/v1/gom_match_events",
    );
    const eventsBody = calls[1]!.body as Record<string, unknown>[];
    expect(eventsBody.length).toBeGreaterThan(0);

    expect(calls[2]!.url).toBe(
      "https://fake-project.supabase.co/rest/v1/gom_match_commands",
    );
    const commandsBody = calls[2]!.body as Record<string, unknown>[];
    expect(commandsBody).toHaveLength(1);
    expect(commandsBody[0]!.player_id).toBe("p1");
    expect((commandsBody[0]!.command as { type: string }).type).toBe("Concede");

    const finalCall = calls[3]!;
    expect(finalCall.url).toBe(
      `https://fake-project.supabase.co/rest/v1/gom_matches?match_id=eq.${matchId}`,
    );
    expect(finalCall.method).toBe("PATCH");
    expect(finalCall.body).toEqual({ complete: true });

    const after = await readStorage(matchId);
    expect(after.flushStatus).toMatchObject({ state: "succeeded" });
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
    expect(calls).toHaveLength(4);

    await triggerFlush(matchId); // simulates a second MatchEnded / a stale alarm racing a waitUntil
    expect(calls).toHaveLength(4); // no new calls — flushStatus is terminal ("succeeded")
  });

  it("a TRANSIENT failure (500) schedules a retry (flushStatus pending, flushRetryAt set); a later successful attempt clears it and marks succeeded", async () => {
    const { matchId } = await playToConcede();
    await resetFlushState(matchId);

    const { fn: failingFetch } = makeFakeFetch([{ status: 500 }]);
    vi.stubGlobal("fetch", failingFetch);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });

    await triggerFlush(matchId);
    const afterFailure = await readStorage(matchId);
    expect(afterFailure.flushStatus).toEqual({ state: "pending", attempts: 1 });
    expect(afterFailure.flushRetryAt).not.toBeNull();
    expect(afterFailure.flushRetryAt!).toBeGreaterThan(Date.now());

    vi.unstubAllGlobals();
    const { fn: succeedingFetch, calls } = makeFakeFetch();
    vi.stubGlobal("fetch", succeedingFetch);

    await triggerFlush(matchId);
    expect(calls).toHaveLength(4);
    const afterSuccess = await readStorage(matchId);
    expect(afterSuccess.flushStatus).toMatchObject({
      state: "succeeded",
      attempts: 2,
    });
    expect(afterSuccess.flushRetryAt).toBeNull();
  });

  // --- Finding 1: terminal vs transient classification ------------------

  it("finding 1: a TERMINAL failure (400, e.g. a Postgres 23514 check-constraint violation) marks flushStatus failed after ONE attempt and never retries again", async () => {
    const { matchId } = await playToConcede();
    await resetFlushState(matchId);

    const { fn, calls } = makeFakeFetch([
      {
        status: 400,
        body: { code: "23514", message: "check constraint violated" },
      },
    ]);
    vi.stubGlobal("fetch", fn);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });

    await triggerFlush(matchId);
    const after = await readStorage(matchId);
    // ROUND-3 FINDING N3: `lastError` carries only `code` + an
    // allowlisted `reason` category — the raw Postgres `message` never
    // reaches storage at all (see the finding N3 describe block below
    // for the dedicated message-never-leaks coverage).
    expect(after.flushStatus).toEqual({
      state: "failed",
      code: "HTTP_400",
      attempts: 1,
      lastError: { code: "23514", reason: "check_constraint_violation" },
    });
    expect(after.flushStatus).not.toHaveProperty("lastError.message");
    expect(after.flushRetryAt).toBeNull();

    // A later alarm/waitUntil racing in makes zero further network calls
    // — the failure is terminal, not "retry until it works".
    await triggerFlush(matchId);
    expect(calls).toHaveLength(1);
  });

  it("finding 1: a persistently transient failure (500 every time) gives up after MAX_FLUSH_ATTEMPTS (8) and marks failed, not retrying forever", async () => {
    const { matchId } = await playToConcede();
    await resetFlushState(matchId);

    const { fn, calls } = makeFakeFetch(
      Array.from({ length: 8 }, () => ({ status: 503 }) as ScriptedOutcome),
    );
    vi.stubGlobal("fetch", fn);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });

    for (let attempt = 1; attempt <= 8; attempt++) {
      await triggerFlush(matchId);
      const status = await debugFlushStatus(matchId);
      if (attempt < 8) {
        expect(status).toEqual({ state: "pending", attempts: attempt });
      } else {
        expect(status).toMatchObject({ state: "failed", attempts: 8 });
      }
    }
    expect(calls).toHaveLength(8);

    // The 9th attempt (a stale alarm, a room-expiry safety-net call, ...)
    // makes zero further network calls — 8 was the cap, not a suggestion.
    await triggerFlush(matchId);
    expect(calls).toHaveLength(8);

    const final = await readStorage(matchId);
    expect(final.flushRetryAt).toBeNull();
  });

  it("finding 1: the DO debug read reports pending/succeeded/failed correctly", async () => {
    const { matchId } = await playToConcede();
    await resetFlushState(matchId);
    expect(await debugFlushStatus(matchId)).toBeUndefined();

    const { fn } = makeFakeFetch();
    vi.stubGlobal("fetch", fn);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });
    await triggerFlush(matchId);
    expect(await debugFlushStatus(matchId)).toMatchObject({
      state: "succeeded",
    });
  });

  // --- Finding 2: sanitized errors ---------------------------------------

  it("finding 2: a 400 body with details/hint/row data is sanitized to {code, message} before it ever reaches flushStatus or a log line", async () => {
    const { matchId } = await playToConcede();
    await resetFlushState(matchId);

    const dangerousBody = {
      code: "23514",
      message: "new row violates check constraint",
      details:
        'Failing row contains (m1, ["p1-real-identity", "p2-real-identity"], [...deck...]).',
      hint: "check gom_matches_winner_is_a_player",
    };
    const { fn } = makeFakeFetch([{ status: 400, body: dangerousBody }]);
    vi.stubGlobal("fetch", fn);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await triggerFlush(matchId);
    const loggedText = errorSpy.mock.calls.flat().join(" ");
    errorSpy.mockRestore();

    expect(loggedText).not.toContain("real-identity");
    expect(loggedText).not.toContain("Failing row");
    expect(loggedText.toLowerCase()).not.toContain("hint");
    // ROUND-3 FINDING N3: `message` itself never reaches a log line
    // either now, not just details/hint.
    expect(loggedText).not.toContain("new row violates check constraint");

    const after = await readStorage(matchId);
    expect(after.flushStatus).toEqual({
      state: "failed",
      code: "HTTP_400",
      attempts: 1,
      lastError: { code: "23514", reason: "check_constraint_violation" },
    });
  });

  // --- Round-3 finding N3: raw PostgREST `message` never persisted/logged

  describe("round-3 finding N3: only an allowlisted {code, reason} ever reaches flushStatus/logs", () => {
    it("a message embedding row-shaped values never reaches flushStatus.lastError or any log line, even for an unlisted error code", async () => {
      const { matchId } = await playToConcede();
      await resetFlushState(matchId);

      // A code NOT on the allowlist, with a message that echoes what a
      // real Postgres error routinely does (a key value from the row).
      const dangerousBody = {
        code: "23503",
        message:
          'Key (winner_id)=(p2-super-secret-identity) is not present in table "players".',
      };
      const { fn } = makeFakeFetch([{ status: 400, body: dangerousBody }]);
      vi.stubGlobal("fetch", fn);
      Object.assign(testEnv, {
        SUPABASE_URL: "https://fake-project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
      });

      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      await triggerFlush(matchId);
      const loggedText = errorSpy.mock.calls.flat().join(" ");
      errorSpy.mockRestore();

      expect(loggedText).not.toContain("super-secret-identity");
      expect(loggedText).not.toContain("Key (winner_id)");

      const after = await readStorage(matchId);
      expect(after.flushStatus).toEqual({
        state: "failed",
        code: "HTTP_400",
        attempts: 1,
        lastError: { code: "23503", reason: "foreign_key_violation" },
      });
      // Belt-and-suspenders: whatever JSON was actually persisted has no
      // `message` field and no trace of the dangerous substring.
      const serialized = JSON.stringify(after.flushStatus);
      expect(serialized).not.toContain("super-secret-identity");
      expect(serialized).not.toContain("message");
    });

    it("an error code not on the allowlist classifies to the generic 'other' reason rather than falling back to the raw message", async () => {
      const { matchId } = await playToConcede();
      await resetFlushState(matchId);

      const { fn } = makeFakeFetch([
        {
          status: 400,
          body: { code: "99999", message: "some brand-new Postgres error" },
        },
      ]);
      vi.stubGlobal("fetch", fn);
      Object.assign(testEnv, {
        SUPABASE_URL: "https://fake-project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
      });

      await triggerFlush(matchId);
      const after = await readStorage(matchId);
      expect(after.flushStatus).toEqual({
        state: "failed",
        code: "HTTP_400",
        attempts: 1,
        lastError: { code: "99999", reason: "other" },
      });
    });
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
    // Marked flushed anyway (skipped, but terminal) — persistence being
    // unconfigured must never leave a match retrying forever.
    expect(after.flushStatus).toMatchObject({ state: "succeeded" });
  });

  // --- Finding 3: durability across a DO eviction ------------------------

  it("finding 3: the gameOver transition durably marks flushStatus pending + arms flushRetryAt in the SAME write, even if attemptFlush is never called at all", async () => {
    const { matchId } = await playToConcede();
    await resetFlushState(matchId); // undo the automatic flush this concede already triggered

    const stub = await getStub(matchId);
    await runInDurableObject(stub, async (instance, state) => {
      const matchState = state.storage.kv.get("matchState");
      // Re-commit the SAME (already-gameOver) matchState through the
      // DO's own atomicWrite — exercising exactly the code path a real
      // MatchEnded transition goes through, WITHOUT ever calling
      // attemptFlush (which resetFlushState above deliberately undid).
      (
        instance as unknown as {
          atomicWrite(input: { matchState: unknown }): unknown;
        }
      ).atomicWrite({ matchState });
    });

    const after = await readStorage(matchId);
    expect(after.flushStatus).toEqual({ state: "pending", attempts: 0 });
    expect(after.flushRetryAt).not.toBeNull();
    expect(after.flushRetryAt!).toBeLessThanOrEqual(Date.now());
  });

  it("finding 3: a room-expiry alarm on an already-gameOver match with a pending flush completes the flush instead of silently doing nothing", async () => {
    const { matchId } = await playToConcede();
    await resetFlushState(matchId);

    const stub = await getStub(matchId);
    // Simulate "the match ended, the durable pending marker landed, but
    // nothing ever ran attemptFlush again" — then make the room-expiry
    // timer the earliest due deadline, exactly as a truly abandoned
    // room's own 2-hour safety net would eventually be.
    await runInDurableObject(stub, async (_instance, state) => {
      const kv = state.storage.kv;
      kv.put("flushStatus", { state: "pending", attempts: 0 });
      const timers = kv.get<Record<string, unknown>>("timers")!;
      kv.put("timers", {
        ...timers,
        flushRetryAt: null,
        roomExpiryAt: Date.now(),
      });
    });

    const { fn, calls } = makeFakeFetch();
    vi.stubGlobal("fetch", fn);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });

    const { runDurableObjectAlarm } = await import("cloudflare:test");
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect(calls).toHaveLength(4); // the room-expiry alarm ran a real flush
    const after = await readStorage(matchId);
    expect(after.flushStatus).toMatchObject({ state: "succeeded" });
  });

  // --- Findings 5 & 7: replay is reproducible from the database alone ---

  /**
   * Finding 7: asserts against the CAPTURED PostgREST body's
   * `final_state_hash` (what was actually persisted), not a value
   * recomputed locally from the live `matchState` — the old version of
   * this test compared against `hashState(matchState)` read straight out
   * of the DO's own storage, which is the SAME function `attemptFlush`
   * itself calls, so it could never have caught a bug in how the record
   * is built independently of the state it's derived from.
   *
   * Finding 5: resolves the replay `EngineContext` via
   * `contentFromStoredSnapshot` from a `StoredContentSnapshot` keyed by
   * `meta.contentVersion` (round-tripped through JSON, standing in for a
   * real `gom_content_versions.manifest` read-back) — never from
   * `getContentSource(testEnv)`/whatever content this repo currently has
   * loaded. Covers concede, timeout, aborted, and mulligan-timeout
   * endings (not just concede).
   */
  async function flushAndAssertReplay(matchId: string): Promise<void> {
    await resetFlushState(matchId);
    const { fn, calls } = makeFakeFetch();
    vi.stubGlobal("fetch", fn);
    Object.assign(testEnv, {
      SUPABASE_URL: "https://fake-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    });
    await triggerFlush(matchId);

    const matchesBody = calls[0]!.body as Record<string, unknown>[];
    const capturedHash = matchesBody[0]!.final_state_hash as string;
    expect(typeof capturedHash).toBe("string");
    expect(capturedHash.length).toBeGreaterThan(0);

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

    // Finding 5: NOT getContentSource(testEnv) — a stored snapshot,
    // looked up by contentVersion, JSON round-tripped to stand in for a
    // real jsonb column read-back.
    const live = loadPublishedContent();
    expect(snapshot.meta.contentVersion).toBe(live.contentVersion);
    const stored: StoredContentSnapshot = JSON.parse(
      JSON.stringify({
        manifest: live.manifest,
        definitions: live.definitions,
      }),
    );
    const { registry } = contentFromStoredSnapshot(stored);
    const ctx = { content: registry };

    const commands = snapshot.commands.map((row) => JSON.parse(row.json));
    const result = replay(createMatchInput, commands, ctx);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.hash).toBe(capturedHash);
    }
  }

  it("replay guarantee: concede", async () => {
    const { matchId } = await playToConcede();
    await flushAndAssertReplay(matchId);
  });

  it("replay guarantee: timeout (finding 7)", async () => {
    const { matchId } = await playToTimeout();
    await flushAndAssertReplay(matchId);
  });

  it("replay guarantee: aborted / room expiry (finding 7)", async () => {
    const { matchId } = await playToAbort();
    await flushAndAssertReplay(matchId);
  });

  it("replay guarantee: mulligan-timeout auto-keep then concede (finding 7)", async () => {
    const { matchId } = await playToMulliganTimeoutThenConcede();
    await flushAndAssertReplay(matchId);
  });

  // --- Round-3 finding N4: every attemptFlush() early return re-arms the
  // alarm ------------------------------------------------------------

  describe("round-3 finding N4: attemptFlush's early bails still re-arm the alarm", () => {
    it("the 'no MatchEnded event in the log' bail still re-schedules a real platform alarm, not just no-ops", async () => {
      const { matchId } = await playToConcede();
      await resetFlushState(matchId);
      const stub = await getStub(matchId);

      // Force the specific (normally-unreachable) bail this finding is
      // about: a gameOver match whose local event log has no MatchEnded
      // event. `flushRetryAt` is a few minutes OUT (not "now") —
      // `runDurableObjectAlarm` below force-fires regardless of the
      // stored deadline, and keeping this genuinely in the future avoids
      // the real workerd runtime auto-re-firing an already-overdue alarm
      // in the background the instant this test's own bail re-arms it to
      // the same past timestamp, which would race the `getAlarm()`
      // assertions below. An unrelated, distinguishable roomExpiryAt
      // further out still stands in for "the room-expiry backstop" the
      // finding names.
      const flushRetryAt = Date.now() + 5 * 60 * 1000;
      const distantRoomExpiry = Date.now() + 60 * 60 * 1000;
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql.exec("DELETE FROM events");
        state.storage.kv.put("flushStatus", { state: "pending", attempts: 0 });
        const timers = state.storage.kv.get<Record<string, unknown>>("timers")!;
        state.storage.kv.put("timers", {
          ...timers,
          flushRetryAt,
          roomExpiryAt: distantRoomExpiry,
        });
      });

      const beforeAlarm = await runInDurableObject(
        stub,
        async (_instance, state) => state.storage.getAlarm(),
      );
      expect(beforeAlarm).not.toBeNull();

      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      errorSpy.mockRestore();

      // The claim taken before the bail was released back to `pending`
      // — not left `inflight` forever.
      const after = await readStorage(matchId);
      expect(after.flushStatus).toEqual({ state: "pending", attempts: 0 });

      // The crux of finding N4: a real platform alarm is still armed
      // after the bail. Pre-fix, this early `return` never called
      // `scheduleNextAlarm()`, so the alarm this invocation consumed was
      // never replaced — `getAlarm()` would be `null` here, silently
      // dropping every remaining timer for this match, room-expiry
      // backstop included.
      const afterAlarm = await runInDurableObject(
        stub,
        async (_instance, state) => state.storage.getAlarm(),
      );
      expect(afterAlarm).not.toBeNull();

      // And specifically: the still-armed alarm still honors the
      // unrelated roomExpiryAt timer this bail must not have dropped.
      const timersAfter = await runInDurableObject(
        stub,
        async (_instance, state) =>
          state.storage.kv.get<Record<string, unknown>>("timers")!,
      );
      expect(timersAfter.roomExpiryAt).toBe(distantRoomExpiry);
      expect(timersAfter.flushRetryAt).toBe(flushRetryAt);
      // getAlarm() reflects the still-future flushRetryAt (the earlier
      // of the two pending deadlines) — the alarm is genuinely re-armed,
      // not incidentally non-null from some unrelated leftover state.
      expect(afterAlarm).toBe(flushRetryAt);

      // Test hygiene: don't leave a real platform alarm armed past this
      // test's own lifetime.
      await runInDurableObject(stub, async (_instance, state) =>
        state.storage.deleteAlarm(),
      );
    });
  });

  // --- Round-3 finding N5: a waitUntil flush racing a flushRetry alarm
  // cannot clobber an already-resolved flush ---------------------------

  describe("round-3 finding N5: flush claim semantics prevent a stale racing attempt from clobbering a resolved flush", () => {
    it("two attemptFlush() calls fired together: only one performs the network flush, the other bails at the claim step", async () => {
      const { matchId } = await playToConcede();
      await resetFlushState(matchId);

      const { fn, calls } = makeFakeFetch();
      vi.stubGlobal("fetch", fn);
      Object.assign(testEnv, {
        SUPABASE_URL: "https://fake-project.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
      });

      const stub = await getStub(matchId);
      await runInDurableObject(stub, async (instance) => {
        const inst = instance as unknown as { attemptFlush(): Promise<void> };
        // Fired together — exactly like a waitUntil-scheduled
        // attemptFlush() (right after a MatchEnded broadcast) racing a
        // flushRetry alarm's own attemptFlush() call for the same match.
        await Promise.all([inst.attemptFlush(), inst.attemptFlush()]);
      });

      // Exactly one full flush's worth of requests (matches, events,
      // commands, complete-PATCH) — the second call's claim saw
      // `inflight` (owned by the first) and made zero network calls of
      // its own, instead of both racing PostgREST independently.
      expect(calls).toHaveLength(4);

      const after = await readStorage(matchId);
      expect(after.flushStatus).toMatchObject({
        state: "succeeded",
        attempts: 1,
      });
    });

    it("tryCompleteFlush ignores a stale attemptId once the claim has been superseded, instead of overwriting a resolved flush", async () => {
      const { matchId } = await playToConcede();
      await resetFlushState(matchId);
      const stub = await getStub(matchId);

      type Claim = { attemptId: string; priorAttempts: number } | null;
      const claim = await runInDurableObject(stub, async (instance) => {
        return (
          instance as unknown as { claimFlushAttempt(): Claim }
        ).claimFlushAttempt();
      });
      expect(claim).not.toBeNull();

      // Simulate the outcome finding N5 is about: while this claim's own
      // network call was still outstanding, the match's flush already
      // resolved through some other path (in production this is the
      // OTHER side of a race; here it's injected directly to prove the
      // guard itself, independent of how such a state is reached).
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.kv.put("flushStatus", {
          state: "succeeded",
          flushedAt: Date.now(),
          attempts: 1,
        });
      });

      // The original claim's (now-stale) result tries to land — a
      // permanent-failure write, the most damaging possible outcome if
      // it were applied over an already-succeeded flush.
      const applied = await runInDurableObject(stub, async (instance) => {
        const inst = instance as unknown as {
          tryCompleteFlush(
            attemptId: string,
            build: () => { flushStatus: unknown },
          ): boolean;
        };
        return inst.tryCompleteFlush(claim!.attemptId, () => ({
          flushStatus: {
            state: "failed",
            code: "HTTP_500",
            attempts: 2,
            lastError: { code: "NETWORK_ERROR", reason: "network_error" },
          },
        }));
      });

      expect(applied).toBe(false);
      const after = await readStorage(matchId);
      // Untouched — still the successful result, not overwritten by the
      // stale attempt's failure.
      expect(after.flushStatus).toMatchObject({ state: "succeeded" });
    });
  });
});
