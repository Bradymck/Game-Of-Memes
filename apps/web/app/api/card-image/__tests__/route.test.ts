import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPublishedContent } from "@gom/content";
import { handleCardImageRequest } from "@/app/api/card-image/handler";
import { resetRateLimitStateForTests } from "@/lib/identity/rateLimit";

function makeRequest(query: string, ip?: string): NextRequest {
  const headers = ip ? { "x-real-ip": ip } : undefined;
  return new NextRequest(
    `http://localhost/api/card-image${query}`,
    headers ? { headers } : undefined,
  );
}

function firstPublishedDesignId(): string {
  const { manifest } = loadPublishedContent();
  const id = Object.keys(manifest.designs)[0];
  if (!id) throw new Error("expected at least one published design");
  return id;
}

describe("GET /api/card-image", () => {
  beforeEach(() => {
    resetRateLimitStateForTests();
  });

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

    expect(imageFetch).toHaveBeenCalledWith(
      expectedUrl,
      expect.any(AbortSignal),
    );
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

  // Finding #7 (MINOR): none of the four gaps below existed before this
  // fix — no timeout, no size cap, no content-type allowlist, no rate
  // limit on the one third-party host this route DOES trust.

  it("502s (never proxies) when the upstream's content-type isn't an image", async () => {
    const id = firstPublishedDesignId();
    const imageFetch = vi.fn().mockResolvedValue(
      new Response("<html>not an image</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    const res = await handleCardImageRequest(
      makeRequest(`?id=${encodeURIComponent(id)}`),
      { imageFetch },
    );
    expect(res.status).toBe(502);
  });

  it("502s (never buffers the whole body) when the upstream response exceeds the size cap", async () => {
    const id = firstPublishedDesignId();
    const oversized = new Uint8Array(5 * 1024 * 1024 + 1);
    const imageFetch = vi.fn().mockResolvedValue(
      new Response(oversized, {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );
    const res = await handleCardImageRequest(
      makeRequest(`?id=${encodeURIComponent(id)}`),
      { imageFetch },
    );
    expect(res.status).toBe(502);
  });

  it("a response at/under the size cap still proxies normally", async () => {
    const id = firstPublishedDesignId();
    const atCap = new Uint8Array(1024);
    const imageFetch = vi.fn().mockResolvedValue(
      new Response(atCap, {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );
    const res = await handleCardImageRequest(
      makeRequest(`?id=${encodeURIComponent(id)}`),
      { imageFetch },
    );
    expect(res.status).toBe(200);
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.byteLength).toBe(1024);
  });

  it("aborts the upstream fetch and 502s if it hangs past the timeout", async () => {
    vi.useFakeTimers();
    try {
      const id = firstPublishedDesignId();
      const imageFetch = vi.fn().mockImplementation(
        (_url: string, signal: AbortSignal) =>
          new Promise<Response>((_resolve, reject) => {
            signal.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      );
      const resPromise = handleCardImageRequest(
        makeRequest(`?id=${encodeURIComponent(id)}`),
        { imageFetch },
      );
      await vi.advanceTimersByTimeAsync(10_000);
      const res = await resPromise;
      expect(res.status).toBe(502);
      expect(imageFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ aborted: true }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("rate-limits repeated requests from the same IP", async () => {
    const id = firstPublishedDesignId();
    const ip = "203.0.113.9";
    // A fresh `Response` per call — a `ReadableStream` body can only be
    // read once, and this loop calls the fake many times.
    const imageFetch = vi.fn().mockImplementation(
      () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
    );
    let lastStatus = 200;
    for (let i = 0; i < 200; i++) {
      const res = await handleCardImageRequest(
        makeRequest(`?id=${encodeURIComponent(id)}`, ip),
        { imageFetch },
      );
      lastStatus = res.status;
      if (lastStatus === 429) break;
    }
    expect(lastStatus).toBe(429);
  });
});
