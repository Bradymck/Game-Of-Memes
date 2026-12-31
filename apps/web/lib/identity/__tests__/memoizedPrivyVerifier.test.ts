import { describe, expect, it, vi } from "vitest";
import { createMemoizedPrivyVerifierFactory } from "../memoizedPrivyVerifier";
import type { PrivyVerifier } from "../privyVerifier";

function fakeVerifier(): PrivyVerifier {
  return { verify: vi.fn().mockResolvedValue({ userId: "did:privy:x" }) };
}

describe("createMemoizedPrivyVerifierFactory", () => {
  it("finding 13: builds the underlying verifier only ONCE for repeated calls with the same (appId, appSecret)", () => {
    const build = vi.fn(fakeVerifier);
    const getVerifier = createMemoizedPrivyVerifierFactory(build);

    getVerifier("app-1", "secret-1");
    getVerifier("app-1", "secret-1");
    getVerifier("app-1", "secret-1");

    expect(build).toHaveBeenCalledTimes(1);
  });

  it("returns the SAME verifier instance across repeated calls with the same pair", () => {
    const build = vi.fn(fakeVerifier);
    const getVerifier = createMemoizedPrivyVerifierFactory(build);

    const first = getVerifier("app-1", "secret-1");
    const second = getVerifier("app-1", "secret-1");

    expect(second).toBe(first);
  });

  it("rebuilds when the (appId, appSecret) pair changes", () => {
    const build = vi.fn(fakeVerifier);
    const getVerifier = createMemoizedPrivyVerifierFactory(build);

    const first = getVerifier("app-1", "secret-1");
    const second = getVerifier("app-2", "secret-2");

    expect(build).toHaveBeenCalledTimes(2);
    expect(second).not.toBe(first);
  });
});
