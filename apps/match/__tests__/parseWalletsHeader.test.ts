import { describe, expect, it } from "vitest";
import { parseWalletsHeader } from "../src/durable/Lobby";

/**
 * Residual 2 (MEDIUM): direct unit coverage of `Lobby.ts`'s internal
 * `X-GoM-Player-Wallets` header parser. Before this fix, a malformed
 * value (not valid JSON, not an array, or containing an entry that isn't
 * a real `0x` + 40-hex address) was silently downgraded to `[]` —
 * indistinguishable from "this identity really has no linked wallets" —
 * which would turn a REAL pending-card ownership claim into a confusing
 * `TOKEN_NOT_OWNED` instead of surfacing that something upstream sent
 * this DO garbage. `parseWalletsHeader` now returns a discriminated
 * result so a malformed header is a distinct, explicit outcome the call
 * site in `fetch()` maps to a 401 (see `lobby.test.ts`'s "residual 2"
 * describe block for that boundary-level test).
 */
describe("parseWalletsHeader", () => {
  it("returns an empty, ok wallets list for a missing header", () => {
    expect(parseWalletsHeader(null)).toEqual({ ok: true, wallets: [] });
  });

  it("returns the parsed wallets for a well-formed JSON array of valid addresses", () => {
    const wallets = [
      "0xaaaa00000000000000000000000000000000aaaa",
      "0xbbbb00000000000000000000000000000000bbbb",
    ];
    expect(parseWalletsHeader(JSON.stringify(wallets))).toEqual({
      ok: true,
      wallets,
    });
  });

  it("returns ok with an empty list for an empty JSON array", () => {
    expect(parseWalletsHeader("[]")).toEqual({ ok: true, wallets: [] });
  });

  it("rejects a header that isn't valid JSON at all", () => {
    expect(parseWalletsHeader("not json")).toEqual({ ok: false });
  });

  it("rejects a header whose JSON value isn't an array", () => {
    expect(parseWalletsHeader(JSON.stringify({ wallets: [] }))).toEqual({
      ok: false,
    });
  });

  it("rejects an array containing a non-string entry", () => {
    expect(parseWalletsHeader(JSON.stringify([123]))).toEqual({ ok: false });
  });

  it("rejects an array containing a string that isn't a valid 0x + 40-hex address", () => {
    expect(parseWalletsHeader(JSON.stringify(["not-an-address"]))).toEqual({
      ok: false,
    });
  });

  it("rejects an array containing a mixed-case/checksummed address (must be lowercase)", () => {
    expect(
      parseWalletsHeader(
        JSON.stringify(["0xAAAA00000000000000000000000000000000AAAA"]),
      ),
    ).toEqual({ ok: false });
  });

  it("rejects the WHOLE array when only ONE entry is malformed — never a partial, silently-filtered list", () => {
    const wallets = [
      "0xaaaa00000000000000000000000000000000aaaa",
      "not-an-address",
    ];
    expect(parseWalletsHeader(JSON.stringify(wallets))).toEqual({
      ok: false,
    });
  });
});
