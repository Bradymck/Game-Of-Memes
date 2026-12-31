import { describe, expect, it } from "vitest";
import { computeManifestChecksum } from "../pipeline/registerVersion";
import {
  contentFromStoredSnapshot,
  loadPublishedContent,
  type StoredContentSnapshot,
} from "../src/publishedContent";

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

// Finding 5: `content:register-version`'s POST body's `manifest` field
// (built in `main()` exactly this way — see that file) must be a real,
// reconstructable `StoredContentSnapshot`, not just documentation of the
// shape. This exercises the exact construction `main()` performs (minus
// the network call, which needs real env vars and isn't this test's job)
// and round-trips it through `contentFromStoredSnapshot`.
describe("the manifest snapshot content:register-version writes (finding 5)", () => {
  it("built the same way main() builds it, is directly consumable by contentFromStoredSnapshot", () => {
    const content = loadPublishedContent();
    const snapshot: StoredContentSnapshot = {
      manifest: content.manifest,
      definitions: content.definitions,
    };

    const rebuilt = contentFromStoredSnapshot(snapshot);
    expect(rebuilt.contentVersion).toBe(content.contentVersion);
    expect(rebuilt.definitions.length).toBe(content.definitions.length);
  });
});
