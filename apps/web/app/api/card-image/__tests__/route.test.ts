import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { loadPublishedContent } from "@gom/content";
import { handleCardImageRequest } from "@/app/api/card-image/handler";

function makeRequest(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/card-image${query}`);
}

function firstPublishedDesignId(): string {
  const { manifest } = loadPublishedContent();
  const id = Object.keys(manifest.designs)[0];
  if (!id) throw new Error("expected at least one published design");
  return id;
}

describe("GET /api/card-image", () => {
  it("400s with no id", async () => {
    const res = await handleCardImageRequest(makeRequest(""), {
      imageFetch: vi.fn(),
    });
    expect(res.status).toBe(400);
  });

  it("404s for an id absent from the published manifest (allowlist rejection)", async () => {
    const imageFetch = vi.fn();
    const res = await handleCardImageRequest(
      makeRequest("?id=not-a-real-definition-id"),
      { imageFetch },
    );
    expect(res.status).toBe(404);
    // The whole point of the allowlist: an unknown id never reaches the
    // upstream fetch at all.
    expect(imageFetch).not.toHaveBeenCalled();
  });

  it("404s for a client-supplied URL passed as if it were an id — never fetches an arbitrary URL", async () => {
    const imageFetch = vi.fn();
    const res = await handleCardImageRequest(
      makeRequest(
        `?id=${encodeURIComponent("https://evil.example.com/x.png")}`,
      ),
      { imageFetch },
    );
    expect(res.status).toBe(404);
    expect(imageFetch).not.toHaveBeenCalled();
  });

  it("proxies the manifest's own sourceImageUrl for a known id, never a caller-supplied one", async () => {
    const id = firstPublishedDesignId();
    const { manifest } = loadPublishedContent();
    const expectedUrl = manifest.designs[id]!.sourceImageUrl;

    const bytes = new Uint8Array([1, 2, 3, 4]);
    const imageFetch = vi.fn().mockResolvedValue(
      new Response(bytes, {
        status: 200,
        headers: { "content-type": "image/webp" },
      }),
    );

    const res = await handleCardImageRequest(
      makeRequest(`?id=${encodeURIComponent(id)}`),
      { imageFetch },
    );

    expect(imageFetch).toHaveBeenCalledWith(expectedUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toContain("max-age");
    const body = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(body)).toEqual(Array.from(bytes));
  });

  it("502s when the upstream fetch fails", async () => {
    const id = firstPublishedDesignId();
    const imageFetch = vi.fn().mockRejectedValue(new Error("network down"));
    const res = await handleCardImageRequest(
      makeRequest(`?id=${encodeURIComponent(id)}`),
      { imageFetch },
    );
    expect(res.status).toBe(502);
  });

  it("502s when the upstream responds non-ok", async () => {
    const id = firstPublishedDesignId();
    const imageFetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 500 }));
    const res = await handleCardImageRequest(
      makeRequest(`?id=${encodeURIComponent(id)}`),
      { imageFetch },
    );
    expect(res.status).toBe(502);
  });
});
