import { test, expect } from "@playwright/test";

/**
 * Stage 2b: covers two things the phase's own gates require —
 *   1. `/deck` renders the starter-card group with no wallet connected
 *      at all (the deck builder no longer requires a wallet just to
 *      build a legal starter-only deck).
 *   2. `/api/card-image` rejects an id absent from the published
 *      manifest — the allowlist that keeps every card image request
 *      same-origin and server-validated, never a client-supplied URL.
 */

test.describe("Deck builder (no wallet)", () => {
  test("renders the starter group without a wallet connected", async ({
    page,
  }) => {
    await page.goto("/deck");

    const starterGroup = page.getByTestId("starter-group");
    await expect(starterGroup).toBeVisible();
    // At least one starter card renders inside the group.
    await expect(starterGroup.locator("img").first()).toBeVisible();

    // The "connect wallet" affordance is offered, but it does not block
    // the starter group from rendering — no full-page wallet gate.
    await expect(
      page.getByRole("button", { name: /connect wallet/i }),
    ).toBeVisible();
  });
});

test.describe("/api/card-image", () => {
  test("404s for an id not in the published content manifest", async ({
    request,
  }) => {
    const res = await request.get(
      "/api/card-image?id=not-a-real-definition-id",
    );
    expect(res.status()).toBe(404);
  });

  test("400s with no id at all", async ({ request }) => {
    const res = await request.get("/api/card-image");
    expect(res.status()).toBe(400);
  });
});
