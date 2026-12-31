import { describe, expect, it, vi } from "vitest";
import {
  ipfsToHttp,
  ipfsGatewayCandidates,
  fetchIpfsJson,
  IPFS_GATEWAYS,
} from "../src/chain/ipfs";
import type { FetchLike } from "../src/chain/ipfs";

/**
 * Finding #14: the retired `nftstorage.link` gateway is replaced with a
 * maintained public gateway list plus a timeout. Every test here uses an
 * injected fake `fetchImpl` — never a real network call.
 */
describe("ipfsToHttp", () => {
  it("maps an ipfs:// URI to the first (highest-priority) gateway", () => {
    expect(ipfsToHttp("ipfs://bafy123/1.json")).toBe(
      `${IPFS_GATEWAYS[0]}bafy123/1.json`,
    );
  });

  it("never returns the retired nftstorage.link gateway", () => {
    expect(ipfsToHttp("ipfs://bafy123/1.json")).not.toContain(
      "nftstorage.link",
    );
    for (const gateway of IPFS_GATEWAYS) {
      expect(gateway).not.toContain("nftstorage.link");
    }
  });

  it("passes a non-ipfs:// URI through unchanged", () => {
    expect(ipfsToHttp("https://example.test/1.json")).toBe(
      "https://example.test/1.json",
    );
  });
});

describe("ipfsGatewayCandidates", () => {
  it("returns one candidate per gateway, in priority order", () => {
    const candidates = ipfsGatewayCandidates("ipfs://bafy123/1.json");
    expect(candidates).toEqual(
      IPFS_GATEWAYS.map((gateway) => `${gateway}bafy123/1.json`),
    );
    expect(candidates.length).toBeGreaterThanOrEqual(2);
  });

  it("a non-ipfs:// URI has exactly one candidate (itself)", () => {
    expect(ipfsGatewayCandidates("https://example.test/1.json")).toEqual([
      "https://example.test/1.json",
    ]);
  });
});

function fakeFetch(
  responsesByUrl: Record<
    string,
    { ok: boolean; status?: number; json?: unknown } | "throw"
  >,
): FetchLike {
  return vi.fn(async (input: string) => {
    const behavior = responsesByUrl[input];
    if (behavior === undefined) {
      throw new Error(`fakeFetch: no fixture registered for ${input}`);
    }
    if (behavior === "throw") {
      throw new Error(`fakeFetch: simulated network failure for ${input}`);
    }
    return {
      ok: behavior.ok,
      status: behavior.status ?? (behavior.ok ? 200 : 500),
      json: async () => behavior.json,
    };
  });
}

describe("fetchIpfsJson", () => {
  it("returns the first gateway's JSON when it succeeds", async () => {
    const url0 = ipfsGatewayCandidates("ipfs://bafy1/1.json")[0]!;
    const fetchImpl = fakeFetch({
      [url0]: { ok: true, json: { name: "ok" } },
    });
    const result = await fetchIpfsJson("ipfs://bafy1/1.json", { fetchImpl });
    expect(result).toEqual({ name: "ok" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("falls through to the next gateway when the first fails (network error) or returns non-2xx", async () => {
    const [url0, url1, url2] = ipfsGatewayCandidates("ipfs://bafy2/1.json");
    const fetchImpl = fakeFetch({
      [url0!]: "throw",
      [url1!]: { ok: false, status: 502 },
      [url2!]: { ok: true, json: { name: "third gateway won" } },
    });
    const result = await fetchIpfsJson("ipfs://bafy2/1.json", { fetchImpl });
    expect(result).toEqual({ name: "third gateway won" });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("throws (never returns fabricated data) once every gateway candidate has failed", async () => {
    const candidates = ipfsGatewayCandidates("ipfs://bafy3/1.json");
    const fixtures: Record<string, "throw"> = {};
    for (const url of candidates) fixtures[url] = "throw";
    const fetchImpl = fakeFetch(fixtures);

    await expect(
      fetchIpfsJson("ipfs://bafy3/1.json", { fetchImpl }),
    ).rejects.toThrow(/every gateway candidate failed/);
    expect(fetchImpl).toHaveBeenCalledTimes(candidates.length);
  });

  it("a gateway slower than timeoutMs is treated as a failure and the next candidate is tried (never hangs indefinitely)", async () => {
    const [url0, url1] = ipfsGatewayCandidates("ipfs://bafy4/1.json");
    const fetchImpl: FetchLike = vi.fn(async (input: string) => {
      if (input === url0) {
        // Never resolves within the test's lifetime on its own — only
        // `fetchIpfsJson`'s own timeout race can move past it.
        return new Promise(() => {});
      }
      return { ok: true, status: 200, json: async () => ({ from: "second" }) };
    });

    const result = await fetchIpfsJson("ipfs://bafy4/1.json", {
      fetchImpl,
      timeoutMs: 20,
    });
    expect(result).toEqual({ from: "second" });
    expect(fetchImpl).toHaveBeenCalledWith(url0);
    expect(fetchImpl).toHaveBeenCalledWith(url1);
  });
});
