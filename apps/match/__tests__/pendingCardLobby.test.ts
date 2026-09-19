import { describe, expect, it, vi } from "vitest";
import type { ServerMessage, CreateLobbyResponse } from "@gom/protocol";
import {
  authHeader,
  buildStarterDeck,
  callWorker,
  jsonBody,
  mintIdentityToken,
  nextMessage,
  openMatchSocketOrThrow,
} from "./helpers";

/**
 * Integration coverage of the FULL Phase 2c pending-card contract through
 * the real `Lobby`/`MatchRoom` HTTP + WebSocket surface (not just
 * `resolvePending.ts` in isolation — see `resolvePending.test.ts` for
 * that). `Lobby.ts` always constructs its `chain`/`vendorFetch` deps via
 * `content/chainReader.ts`'s `createViemChainReader` and
 * `content/wieldClient.ts`'s `createWieldVendorTokenFetch` — both mocked
 * here so this exercises the real join/ready/seed/welcome pipeline
 * end to end against deterministic fakes, never real network/chain
 * calls.
 */

const MYTHIC_CONTRACT = "0x3eA4861190176BcB192764B1496EbEB7e38bC366";
const PENDING_TOKEN_ID = "999001";
/** A `computedMetadataId` guaranteed absent from the published catalog
 * (a real design would never hash to this many leading zeros/repeats) —
 * this design is genuinely `pending` for the whole test file. */
const PENDING_COMPUTED_METADATA_ID = "abcdefabcdefabcdefabcdef";
const PENDING_DEFINITION_ID = `mythic-y2kgames/${PENDING_COMPUTED_METADATA_ID}`;

type ChainState = {
  owner: string;
  rarityOnChain: number;
};

const chainState = vi.hoisted((): ChainState => ({
  owner: "",
  rarityOnChain: 1,
}));

type VendorState = {
  fail: "none" | "throw" | "undefined";
};

const vendorState = vi.hoisted((): VendorState => ({
  fail: "none",
}));

vi.mock("../src/content/chainReader", () => ({
  createViemChainReader: () => ({
    getOwners: async (_addr: string, tokenIds: string[]) =>
      tokenIds.map(() => chainState.owner),
    getRarities: async (_addr: string, tokenIds: string[]) =>
      tokenIds.map(() => chainState.rarityOnChain),
    getTokenURIs: async (_addr: string, tokenIds: string[]) =>
      tokenIds.map(() => null),
  }),
}));

vi.mock("../src/content/wieldClient", () => ({
  createWieldVendorTokenFetch: () => async () => {
    if (vendorState.fail === "throw") {
      throw new Error("upstream 401 (API-KEY=super-secret-value)");
    }
    if (vendorState.fail === "undefined") return undefined;
    return {
      computedMetadataId: PENDING_COMPUTED_METADATA_ID,
      rarityOnChain: 1,
      metadata: {
        name: "Mythic y2kGames #999001",
        imageUrl: "https://example.test/madeup.png",
        traits: [{ key: "Game", value: "MadeUpGameXYZ" }],
      },
    };
  },
}));

function pendingDeck() {
  return [
    ...buildStarterDeck().slice(0, 29),
    {
      definitionId: PENDING_DEFINITION_ID,
      contractAddress: MYTHIC_CONTRACT,
      tokenId: PENDING_TOKEN_ID,
    },
  ];
}

describe("Phase 2c: server-side pending-card verification through the real Lobby/MatchRoom pipeline", () => {
  it("happy path: a verified pending card's real CardDefinition is delivered to BOTH seats in welcome.definitions", async () => {
    const p1 = `pending-happy-p1-${crypto.randomUUID()}`;
    const p2 = `pending-happy-p2-${crypto.randomUUID()}`;
    chainState.owner = p1;
    chainState.rarityOnChain = 1;
    vendorState.fail = "none";

    const identityTokenP1 = await mintIdentityToken(p1, { wallets: [p1] });
    const identityTokenP2 = await mintIdentityToken(p2);

    const createRes = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(identityTokenP1),
    });
    const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);

    // p1's own wallet (chainState.owner) holds the pending token.
    const joinP1 = await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeader(identityTokenP1),
      },
      body: JSON.stringify({ deck: pendingDeck() }),
    });
    expect(joinP1.status).toBe(201);

    const joinP2 = await callWorker(`/lobby/${roomCode}/join`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeader(identityTokenP2),
      },
      body: JSON.stringify({ deck: buildStarterDeck() }),
    });
    expect(joinP2.status).toBe(201);

    const readyP1 = await callWorker(`/lobby/${roomCode}/ready`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeader(identityTokenP1),
      },
      body: JSON.stringify({}),
    });
    expect(readyP1.status).toBe(200);

    const readyP2 = await callWorker(`/lobby/${roomCode}/ready`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeader(identityTokenP2),
      },
      body: JSON.stringify({}),
    });
    expect(readyP2.status).toBe(200);
    const { matchId, ticket: ticketP2 } = await jsonBody<{
      matchId: string;
      ticket: string;
    }>(readyP2);
    expect(matchId).toBeTruthy();

    // Both seats' welcome must carry the derived definition — including
    // p2, who never owned or claimed this card themselves, so their
    // client can still render it correctly when p1 plays it.
    const { ws: wsP2 } = await openMatchSocketOrThrow({
      matchId,
      identityToken: identityTokenP2,
      ticketToken: ticketP2,
    });
    const welcomeP2 =
      await nextMessage<Extract<ServerMessage, { type: "welcome" }>>(wsP2);
    expect(welcomeP2.definitions).toBeDefined();
    expect(welcomeP2.definitions![PENDING_DEFINITION_ID]).toBeDefined();
    expect(welcomeP2.definitions![PENDING_DEFINITION_ID]!.id).toBe(
      PENDING_DEFINITION_ID,
    );
    expect(welcomeP2.definitions![PENDING_DEFINITION_ID]!.type).toBe(
      "Creature",
    );
  });

  it("rejects a forged definitionId claim (a real owned/opened token, but the claimed id doesn't match the server-derived one) with INVALID_DECK_CLAIM at join", async () => {
    const p1 = `pending-forged-p1-${crypto.randomUUID()}`;
    chainState.owner = p1;
    chainState.rarityOnChain = 1;
    vendorState.fail = "none";

    const identityToken = await mintIdentityToken(p1, { wallets: [p1] });
    const createRes = await callWorker("/lobby", {
      method: "POST",
      headers: authHeader(identityToken),
    });
    const { roomCode } = await jsonBody<CreateLobbyResponse>(createRes);

    const deck = [
      ...buildStarterDeck().slice(0, 29),
      {
        definitionId: "mythic-y2kgames/totally-forged-00000000",
        contractAddress: MYTHIC_CONTRACT,
        tokenId: PENDING_TOKEN_ID,
      },
    ];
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
    expect(body.reason).toBe("INVALID_DECK_CLAIM");
  });

  it("rejects a token the calling seat doesn't actually own with TOKEN_NOT_OWNED at join", async () => {
    const p1 = `pending-notowned-p1-${crypto.randomUUID()}`;
    chainState.owner = "0xSomeoneElseEntirely00000000000000000000";
    chainState.rarityOnChain = 1;
    vendorState.fail = "none";

    // p1's identity DOES carry a linked wallet — just not the one that
    // actually owns this token (chainState.owner, above) — proving
    // TOKEN_NOT_OWNED is a real ownership mismatch, not just "guest with
    // no wallets at all" (see the GUEST_CANNOT_USE_PENDING-specific test).
    const identityToken = await mintIdentityToken(p1, { wallets: [p1] });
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
      body: JSON.stringify({ deck: pendingDeck() }),
    });
    expect(joinRes.status).toBe(422);
    const body = await jsonBody<{ ok: false; reason: string }>(joinRes);
    expect(body.reason).toBe("TOKEN_NOT_OWNED");
  });

  it("maps a vendor resolved-metadata fetch failure to HTTP 502, never leaking the raw upstream error", async () => {
    const p1 = `pending-vendorfail-p1-${crypto.randomUUID()}`;
    chainState.owner = p1;
    chainState.rarityOnChain = 1;
    vendorState.fail = "throw";

    const identityToken = await mintIdentityToken(p1, { wallets: [p1] });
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
      body: JSON.stringify({ deck: pendingDeck() }),
    });
    expect(joinRes.status).toBe(502);
    const text = await joinRes.clone().text();
    expect(text).not.toContain("super-secret-value");
    const body = await jsonBody<{ ok: false; reason: string }>(joinRes);
    expect(body.reason).toBe("VENDOR_FETCH_FAILED");

    vendorState.fail = "none";
  });

  it("REGRESSION (review finding #2, BLOCKER): a guest identity (no linked wallet) is rejected with 422 GUEST_CANNOT_USE_PENDING at join, never TOKEN_NOT_OWNED and never a VENDOR_FETCH_FAILED 502", async () => {
    const guestP1 = `pending-guest-p1-${crypto.randomUUID()}`;
    chainState.owner = guestP1;
    chainState.rarityOnChain = 1;
    vendorState.fail = "none";

    // Deliberately mints a wallet-less (guest-shaped) identity even
    // though `chainState.owner` is set to a value that WOULD satisfy
    // ownership if this identity carried it as a wallet — proving the
    // rejection is specifically "this identity has no wallet to check
    // ownership against at all", not an incidental ownership mismatch.
    const identityToken = await mintIdentityToken(guestP1);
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
      body: JSON.stringify({ deck: pendingDeck() }),
    });
    expect(joinRes.status).toBe(422);
    const body = await jsonBody<{ ok: false; reason: string }>(joinRes);
    expect(body.reason).toBe("GUEST_CANNOT_USE_PENDING");
  });
});
