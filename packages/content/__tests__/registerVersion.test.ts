import { describe, expect, it } from "vitest";
import { computeManifestChecksum } from "../pipeline/registerVersion";

describe("computeManifestChecksum (content:register-version)", () => {
  it("is deterministic and independent of key insertion order", () => {
    const a = computeManifestChecksum({
      collections: {
        "based-kids": { checksum: "aaa" },
        "the-cartel": { checksum: "bbb" },
      },
    });
    const b = computeManifestChecksum({
      collections: {
        "the-cartel": { checksum: "bbb" },
        "based-kids": { checksum: "aaa" },
      },
    });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
  });

  it("changes when any collection's checksum changes", () => {
    const before = computeManifestChecksum({
      collections: { "based-kids": { checksum: "aaa" } },
    });
    const after = computeManifestChecksum({
      collections: { "based-kids": { checksum: "aab" } },
    });
    expect(before).not.toBe(after);
  });

  it("changes when a collection is added or removed", () => {
    const one = computeManifestChecksum({
      collections: { "based-kids": { checksum: "aaa" } },
    });
    const two = computeManifestChecksum({
      collections: {
        "based-kids": { checksum: "aaa" },
        "the-cartel": { checksum: "bbb" },
      },
    });
    expect(one).not.toBe(two);
  });
});
