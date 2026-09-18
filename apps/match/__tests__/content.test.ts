import { loadPublishedContent } from "@gom/content";
import { describe, expect, it } from "vitest";
import type { CreateLobbyResponse, LobbyStateResponse } from "@gom/protocol";
import { getContentSource } from "../src/content/registry";
import {
  authHeader,
  buildStarterDeck,
  callWorker,
  jsonBody,
  mintIdentityToken,
} from "./helpers";

/**
 * Stage 2b: the match server's content source is now the published
 * `packages/content` snapshot (`generated/*.json` + the starter set), not
 * the old STARTER_SET-only placeholder. These tests cover the two things
 * `STATE.md`'s Phase 2 stage 2b entry promises for `apps/match`:
 *   1. `getContentSource`/`buildContentRegistry` really do load the full
 *      published catalog (a real generated collection id resolves, not
 *      only starter ids).
 *   2. Online lobby deck validation is pinned to that same published
 *      content and rejects a card outside it, exactly as it already did
 *      for a nonsense id — this is a regression check that the cutover
 *      didn't accidentally loosen (or break) that gate.
 */

function firstGeneratedDefinitionId(): string {
  const content = loadPublishedContent();
  const generated = content.definitions.find(
    (d) => d.id.includes("/") && !d.id.startsWith("legacy/"),
  );
  if (!generated) {
    throw new Error(
      "content.test.ts: expected at least one generated (non-starter) definition",
    );
  }
  return generated.id;
}

describe("apps/match content loading (stage 2b)", () => {
  it("getContentSource returns the same definitions/contentVersion as loadPublishedContent()", () => {
    const published = loadPublishedContent();
    const source = getContentSource({});
    expect(source.contentVersion).toBe(published.contentVersion);
    expect(source.definitions.length).toBe(published.definitions.length);
    expect(source.definitions.map((d) => d.id).sort()).toEqual(
      published.definitions.map((d) => d.id).sort(),
    );
  });

  it("contentVersion is the manifest's real semver, not the old starter placeholder", () => {
    const source = getContentSource({});
    expect(source.contentVersion).not.toBe("starter-0.0.0");
    expect(source.contentVersion).toBe(
      loadPublishedContent().manifest.contentVersion,
    );
  });

  it("a real generated (non-starter) card is a legal online deck, not just starter ids", async () => {
    const generatedId = firstGeneratedDefinitionId();
    const deck = Array<string>(30).fill(generatedId);

    const identityToken = await mintIdentityToken("gen-p1");
    const createRes = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(identityToken),
    });
    expect(createRes.status).toBe(201);
    const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);

    const joinRes = await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeader(identityToken),
      },
      body: JSON.stringify({ deck }),
    });
    // Accepted at join (not rejected as UNKNOWN_CARD) — proves the
    // registry Lobby validates against actually contains this generated
    // definition, not only STARTER_SET's ids.
    expect(joinRes.status).toBe(201);
    const state = await jsonBody<LobbyStateResponse>(joinRes);
    expect(state.status).toBe("waiting");
  });

  it("still rejects a card that exists in neither the starter set nor the published catalog", async () => {
    const deck = Array<string>(30).fill("not-a-real-card");
    const identityToken = await mintIdentityToken("bad-p1");
    const createRes = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(identityToken),
    });
    const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);

    const joinRes = await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeader(identityToken),
      },
      body: JSON.stringify({ deck }),
    });
    expect(joinRes.status).toBe(422);
    const body = await jsonBody<{ ok: false; reason: string }>(joinRes);
    expect(body.reason).toBe("INVALID_DECK");
  });

  it("MAJOR regression (finding #3): a deck id absent from the published manifest is rejected with a PENDING_CARD error, not silently skipped", async () => {
    // Before the fix, `Lobby.ts` never passed `pendingDefinitionIds` to
    // `validateDeckAgainstFormat`, so `ONLINE_FORMAT.allowPending: false`
    // never actually ran the pending check — the described protection was
    // dead code. A namespaced, well-formed-looking id that simply isn't
    // in the published manifest (never a starter id) exercises the exact
    // code path `computePendingDefinitionIds` adds.
    const deck = Array<string>(30).fill("based-kids/not-yet-published");
    const identityToken = await mintIdentityToken("pending-p1");
    const createRes = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(identityToken),
    });
    const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);

    const joinRes = await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeader(identityToken),
      },
      body: JSON.stringify({ deck }),
    });
    expect(joinRes.status).toBe(422);
    const body = await jsonBody<{
      ok: false;
      reason: string;
      errors: { code: string; message: string }[];
    }>(joinRes);
    expect(body.reason).toBe("INVALID_DECK");
    expect(body.errors.some((e) => e.code === "PENDING_CARD")).toBe(true);
  });

  it("a legal all-starter deck (unaffected by the cutover) still joins fine", async () => {
    const identityToken = await mintIdentityToken("starter-p1");
    const createRes = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(identityToken),
    });
    const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);
    const joinRes = await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeader(identityToken),
      },
      body: JSON.stringify({ deck: buildStarterDeck() }),
    });
    expect(joinRes.status).toBe(201);
  });
});
