import { describe, expect, it } from "vitest";
import {
  CreateLobbyResponseSchema,
  IdentityPayloadSchema,
  JoinLobbyRequestSchema,
  PendingDeckEntrySchema,
  deckEntryDefinitionId,
  LobbyStateResponseSchema,
  MatchTicketPayloadSchema,
  ReadyRequestSchema,
  ReadyResponseSchema,
  formatWsSubprotocol,
  parseWsSubprotocol,
} from "../src/lobby";
import { PROTOCOL_VERSION } from "../src/version";

describe("CreateLobbyResponseSchema", () => {
  it("round-trips", () => {
    const res = { roomCode: "ABCD23", lobbyId: "lobby_1" };
    expect(CreateLobbyResponseSchema.parse(res)).toEqual(res);
  });

  it("rejects a room code with an ambiguous glyph position but wrong length", () => {
    expect(() =>
      CreateLobbyResponseSchema.parse({ roomCode: "ABC", lobbyId: "x" }),
    ).toThrow();
  });
});

describe("JoinLobbyRequestSchema", () => {
  it("round-trips", () => {
    const req = { deck: Array(30).fill("common-pup") };
    expect(JoinLobbyRequestSchema.parse(req)).toEqual(req);
  });

  // Finding 1: `playerId` used to be a body field, letting any caller join
  // as anyone. It is no longer part of this schema at all — the verified
  // identity token is the only source of "who is joining" — and `.strict()`
  // means a client (stale or malicious) that still sends one gets a hard
  // parse failure instead of the field being silently dropped.
  it("rejects a body carrying a playerId field", () => {
    expect(() =>
      JoinLobbyRequestSchema.parse({
        playerId: "victim",
        deck: Array(30).fill("common-pup"),
      }),
    ).toThrow();
  });

  // Finding 7: unbounded deck at join. The array is capped at the
  // ruleset's deck size and each entry at a generous max length.
  it("rejects a deck longer than the ruleset's deck size", () => {
    expect(() =>
      JoinLobbyRequestSchema.parse({ deck: Array(31).fill("common-pup") }),
    ).toThrow();
  });

  it("rejects an individual definition id longer than 160 characters", () => {
    expect(() =>
      JoinLobbyRequestSchema.parse({ deck: ["x".repeat(161)] }),
    ).toThrow();
  });

  it("accepts a real Phase 2c rich-collection id shape (slug/name-hex8) well under the cap", () => {
    const id = "vibe-most-wanted/vitalik-jumpterin-69815149";
    expect(id.length).toBeLessThan(160);
    expect(JoinLobbyRequestSchema.parse({ deck: [id] })).toEqual({
      deck: [id],
    });
  });

  // Phase 2c: a deck entry may also be a pending-card token reference —
  // the server independently re-derives and verifies the claimed id from
  // `contractAddress`/`tokenId` rather than trusting it (see
  // `PendingDeckEntrySchema`'s own doc comment).
  it("round-trips a deck mixing plain ids and pending-card token references", () => {
    const req = {
      deck: [
        "common-pup",
        {
          definitionId: "mythic-y2kgames/tekken-1234abcd",
          contractAddress: "0x3eA4861190176BcB192764B1496EbEB7e38bC366",
          tokenId: "256",
        },
      ],
    };
    expect(JoinLobbyRequestSchema.parse(req)).toEqual(req);
  });

  it("rejects a pending-card entry with a malformed contractAddress", () => {
    expect(() =>
      JoinLobbyRequestSchema.parse({
        deck: [
          {
            definitionId: "mythic-y2kgames/tekken-1234abcd",
            contractAddress: "not-an-address",
            tokenId: "256",
          },
        ],
      }),
    ).toThrow();
  });

  it("rejects a pending-card entry carrying an extra unknown field", () => {
    expect(() =>
      PendingDeckEntrySchema.parse({
        definitionId: "mythic-y2kgames/tekken-1234abcd",
        contractAddress: "0x3eA4861190176BcB192764B1496EbEB7e38bC366",
        tokenId: "256",
        owner: "0xSneakyExtraField000000000000000000000",
      }),
    ).toThrow();
  });
});

describe("deckEntryDefinitionId", () => {
  it("returns the string itself for a plain entry", () => {
    expect(deckEntryDefinitionId("common-pup")).toBe("common-pup");
  });

  it("returns the claimed definitionId for a pending entry", () => {
    expect(
      deckEntryDefinitionId({
        definitionId: "mythic-y2kgames/tekken-1234abcd",
        contractAddress: "0x3eA4861190176BcB192764B1496EbEB7e38bC366",
        tokenId: "256",
      }),
    ).toBe("mythic-y2kgames/tekken-1234abcd");
  });
});

describe("LobbyStateResponseSchema", () => {
  it("round-trips a waiting lobby using seat labels, never a raw playerId", () => {
    const res = {
      roomCode: "ABCD23",
      status: "waiting" as const,
      seats: [
        { seat: "p1" as const, ready: false, hasTicket: false, you: true },
      ],
    };
    expect(LobbyStateResponseSchema.parse(res)).toEqual(res);
  });

  it("round-trips a started lobby with a matchId, only the caller's seat marked you", () => {
    const res = {
      roomCode: "ABCD23",
      status: "started" as const,
      seats: [
        { seat: "p1" as const, ready: true, hasTicket: true, you: true },
        { seat: "p2" as const, ready: true, hasTicket: true, you: false },
      ],
      matchId: "m1",
    };
    expect(LobbyStateResponseSchema.parse(res)).toEqual(res);
  });

  it("round-trips a started lobby carrying the calling seat's ticket", () => {
    const res = {
      roomCode: "ABCD23",
      status: "started" as const,
      seats: [
        { seat: "p1" as const, ready: true, hasTicket: true, you: true },
        { seat: "p2" as const, ready: true, hasTicket: true, you: false },
      ],
      matchId: "m1",
      ticket: "payload.signature",
    };
    expect(LobbyStateResponseSchema.parse(res)).toEqual(res);
  });

  it("rejects an invalid status", () => {
    expect(() =>
      LobbyStateResponseSchema.parse({
        roomCode: "ABCD23",
        status: "cancelled",
        seats: [],
      }),
    ).toThrow();
  });

  it("rejects a seat carrying a raw playerId instead of a seat label", () => {
    expect(() =>
      LobbyStateResponseSchema.parse({
        roomCode: "ABCD23",
        status: "waiting",
        seats: [{ playerId: "p1", ready: false, hasTicket: false }],
      }),
    ).toThrow();
  });
});

describe("ReadyRequestSchema / ReadyResponseSchema", () => {
  // Finding 1: no fields at all now — which seat is readying comes only
  // from the verified identity token, never a request body.
  it("round-trips an empty ready request", () => {
    expect(ReadyRequestSchema.parse({})).toEqual({});
  });

  it("rejects a body carrying a playerId field", () => {
    expect(() => ReadyRequestSchema.parse({ playerId: "p1" })).toThrow();
  });

  it("round-trips a ready response with a ticket", () => {
    const res = { status: "started" as const, matchId: "m1", ticket: "t1" };
    expect(ReadyResponseSchema.parse(res)).toEqual(res);
  });
});

describe("MatchTicketPayloadSchema", () => {
  it("round-trips with the gom-match audience", () => {
    const payload = {
      matchId: "m1",
      playerId: "p1",
      jti: "jti_1",
      exp: 1_800_000_000,
      aud: "gom-match" as const,
    };
    expect(MatchTicketPayloadSchema.parse(payload)).toEqual(payload);
  });

  // Finding 1: domain separation. An identity-shaped payload (even one
  // with a plausible `aud`-like field) must never parse as a ticket.
  it("rejects a payload with any other audience", () => {
    expect(() =>
      MatchTicketPayloadSchema.parse({
        matchId: "m1",
        playerId: "p1",
        jti: "jti_1",
        exp: 1_800_000_000,
        aud: "gom-lobby",
      }),
    ).toThrow();
  });
});

describe("IdentityPayloadSchema", () => {
  it("round-trips with the gom-lobby audience", () => {
    const payload = {
      sub: "0xabc",
      wallets: ["0xaaaa00000000000000000000000000000000aaaa"],
      iat: 1_000,
      exp: 2_000,
      aud: "gom-lobby" as const,
      typ: "identity" as const,
    };
    expect(IdentityPayloadSchema.parse(payload)).toEqual(payload);
  });

  it("rejects a missing wallets field (review finding #2, BLOCKER)", () => {
    const payload = {
      sub: "0xabc",
      iat: 1_000,
      exp: 2_000,
      aud: "gom-lobby" as const,
      typ: "identity" as const,
    };
    expect(() => IdentityPayloadSchema.parse(payload)).toThrow();
  });

  it("accepts an empty wallets array (the guest case)", () => {
    const payload = {
      sub: "guest:abc",
      wallets: [] as string[],
      iat: 1_000,
      exp: 2_000,
      aud: "gom-lobby" as const,
      typ: "identity" as const,
    };
    expect(IdentityPayloadSchema.parse(payload)).toEqual(payload);
  });

  it("rejects a wallets array longer than IDENTITY_MAX_WALLETS", () => {
    const payload = {
      sub: "0xabc",
      wallets: Array.from({ length: 6 }, (_, i) => `0xwallet${i}`),
      iat: 1_000,
      exp: 2_000,
      aud: "gom-lobby" as const,
      typ: "identity" as const,
    };
    expect(() => IdentityPayloadSchema.parse(payload)).toThrow();
  });

  // Residual 2 (MEDIUM): `wallets` entries are untrusted input at this
  // schema layer too (not just `auth/identity.ts`'s hand-written guard) —
  // a malformed entry must never parse successfully here either.
  describe("residual 2: wallet address format guard", () => {
    it("rejects a wallets entry that isn't a 0x-prefixed hex address", () => {
      const payload = {
        sub: "0xabc",
        wallets: ["not-an-address"],
        iat: 1_000,
        exp: 2_000,
        aud: "gom-lobby" as const,
        typ: "identity" as const,
      };
      expect(() => IdentityPayloadSchema.parse(payload)).toThrow();
    });

    it("rejects a mixed-case/checksummed wallets entry (must be lowercase)", () => {
      const payload = {
        sub: "0xabc",
        wallets: ["0xAAAA00000000000000000000000000000000AAAA"],
        iat: 1_000,
        exp: 2_000,
        aud: "gom-lobby" as const,
        typ: "identity" as const,
      };
      expect(() => IdentityPayloadSchema.parse(payload)).toThrow();
    });

    it("accepts a well-formed lowercase 0x + 40-hex wallets entry", () => {
      const payload = {
        sub: "0xabc",
        wallets: ["0xaaaa00000000000000000000000000000000aaaa"],
        iat: 1_000,
        exp: 2_000,
        aud: "gom-lobby" as const,
        typ: "identity" as const,
      };
      expect(IdentityPayloadSchema.parse(payload)).toEqual(payload);
    });
  });

  // Domain separation, the other direction: a ticket-shaped/audienced
  // payload must never parse as identity.
  it("rejects a payload with any other audience", () => {
    expect(() =>
      IdentityPayloadSchema.parse({
        sub: "0xabc",
        iat: 1_000,
        exp: 2_000,
        aud: "gom-match",
        typ: "identity",
      }),
    ).toThrow();
  });

  // Finding 9: `typ` is required and checked independently of `aud` — see
  // `auth/identity.ts`'s doc comment on why this second tag exists
  // (shared-secret domain separation from `apps/web/lib/identity/
  // guestCookie.ts`'s dev-guest cookie).
  it("rejects a payload with any other typ", () => {
    expect(() =>
      IdentityPayloadSchema.parse({
        sub: "0xabc",
        iat: 1_000,
        exp: 2_000,
        aud: "gom-lobby",
        typ: "guest-cookie",
      }),
    ).toThrow();
  });
});

describe("WebSocket subprotocol encode/decode", () => {
  it("round-trips a fresh connect (identity + ticket)", () => {
    const header = formatWsSubprotocol("id-token-abc", "ticket-token-xyz");
    expect(header).toBe(
      `gom.v${PROTOCOL_VERSION}, identity.id-token-abc, ticket.ticket-token-xyz`,
    );
    expect(parseWsSubprotocol(header)).toEqual({
      version: PROTOCOL_VERSION,
      identityToken: "id-token-abc",
      ticketToken: "ticket-token-xyz",
    });
  });

  it("round-trips a reconnect (identity only, no ticket segment)", () => {
    const header = formatWsSubprotocol("id-token-abc");
    expect(header).toBe(`gom.v${PROTOCOL_VERSION}, identity.id-token-abc`);
    expect(parseWsSubprotocol(header)).toEqual({
      version: PROTOCOL_VERSION,
      identityToken: "id-token-abc",
      ticketToken: null,
    });
  });

  it("returns null for a header missing the identity part", () => {
    expect(parseWsSubprotocol(`gom.v${PROTOCOL_VERSION}`)).toBeNull();
    expect(
      parseWsSubprotocol(`gom.v${PROTOCOL_VERSION}, ticket.abc`),
    ).toBeNull();
  });

  it("returns null for a null header", () => {
    expect(parseWsSubprotocol(null)).toBeNull();
  });

  // Finding 14: `parseWsSubprotocol` used to accept "gom.v1junk" because
  // `Number.parseInt` ignores trailing garbage. The version segment must
  // now match `^gom\.v(\d+)$` exactly.
  it("rejects a version segment with trailing junk", () => {
    expect(parseWsSubprotocol("gom.v1junk, identity.abc")).toBeNull();
  });

  it("rejects an empty identity token", () => {
    expect(parseWsSubprotocol("gom.v1, identity.")).toBeNull();
  });

  it("rejects an empty ticket token when the segment is present", () => {
    expect(parseWsSubprotocol("gom.v1, identity.abc, ticket.")).toBeNull();
  });
});
