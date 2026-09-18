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
    // Phase 2c: a garbage/made-up id is structurally indistinguishable
    // from a REAL design that just isn't published yet — the server
    // can't tell them apart without a token reference to verify against,
    // so both are rejected the SAME way (422, `PENDING_CARD` — "no token
    // reference to verify this claim"), one step earlier than the old
    // `UNKNOWN_CARD`/`INVALID_DECK` structural check ever runs. The
    // outcome this test actually cares about — a bogus id can never ride
    // into an online match — still holds; only the specific code/stage
    // that catches it changed.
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
    expect(body.reason).toBe("PENDING_CARD");
  });

  it("MAJOR regression (finding #3, Phase 2c revision): a deck id absent from the published manifest with NO token reference is rejected with a PENDING_CARD error, not silently accepted", async () => {
    // Phase 2c: pending cards are now ALLOWED online (`ONLINE_FORMAT.
    // allowPending: true`), but ONLY once independently verified server-
    // side (`resolvePending.ts`) from a `{definitionId, contractAddress,
    // tokenId}` token reference the client must supply alongside the
    // claim. A deck entry that's just a bare pending-looking STRING (no
    // reference to verify at all) is rejected outright, with the same
    // `PENDING_CARD` code the pre-Phase-2c blanket gate used — this is
    // `verifyPendingEntries`'s own "missing token reference" branch, not
    // the format-level check finding #3 originally fixed (that mechanism
    // moved; the protection it exists to guarantee — a pending id can
    // never ride along unverified — did not weaken). A legal starter
    // deck with exactly ONE slot swapped for the pending id (rather than
    // 30 copies of the same non-generic id, which would ALSO fail
    // `validateDeck`'s own copy-cap check first and never reach the
    // pending-specific path this test means to isolate).
    const deck = [
      ...buildStarterDeck().slice(0, 29),
      "based-kids/not-yet-published",
    ];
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
      definitionIds: string[];
    }>(joinRes);
    expect(body.reason).toBe("PENDING_CARD");
    expect(body.definitionIds).toContain("based-kids/not-yet-published");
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
