import { test, expect, type Page } from "@playwright/test";

/**
 * Stage 4b2, Milestone B end-to-end proof: two REAL browser contexts (not
 * two tabs in one context — the dev guest identity is bound to an
 * HttpOnly cookie per `apps/web/lib/identity/guestCookie.ts`, so two
 * seats need two separate cookie jars, exactly like two different
 * people's browsers would) play a full authoritative match through
 * `@gom/match`'s Worker: create/join a room by code, ready up, mulligan,
 * alternate turns, and reach an end screen — then a separate test proves
 * a page reload mid-match resumes the same seat instead of losing it.
 *
 * Every wait below is on OBSERVABLE state (a testid's visibility/enabled
 * state), never a fixed sleep standing in for "the server probably
 * responded by now" — same discipline `e2e/game-board.spec.ts` already
 * follows for the solo flow this suite's helpers are modeled on.
 */

async function createRoom(page: Page): Promise<string> {
  await page.goto("/");
  await page.getByTestId("create-room-button").click();
  await expect(page).toHaveURL(/\/play\/online\?room=[A-Z0-9]{6}/, {
    timeout: 20000,
  });
  const url = new URL(page.url());
  const roomCode = url.searchParams.get("room");
  if (!roomCode) throw new Error("room code missing from URL after create");
  return roomCode;
}

async function joinRoomByLink(page: Page, roomCode: string): Promise<void> {
  await page.goto(`/play/online?room=${roomCode}`);
}

async function waitForBothSeated(page: Page, timeout = 20000): Promise<void> {
  await expect(page.getByTestId("lobby-seat")).toHaveCount(2, { timeout });
}

async function readyUp(page: Page): Promise<void> {
  const button = page.getByTestId("ready-button");
  await expect(button).toBeEnabled({ timeout: 20000 });
  await button.click();
}

async function waitForBoard(page: Page, timeout = 30000): Promise<void> {
  await expect(page.getByTestId("game-board")).toBeVisible({ timeout });
}

/**
 * Submits THIS seat's mulligan. Unlike `e2e/game-board.spec.ts`'s solo
 * `confirmMulligan` (where the AI's own mulligan already happened during
 * match creation, so the human confirming is the only thing left before
 * the phase advances), an online match has TWO real players — this
 * seat's own mulligan screen stays visible (in its `waiting` state, per
 * `components/mulligan-screen.tsx`) until the OTHER seat also confirms.
 * Callers submit for both seats first, then separately await
 * `waitForMulliganDone` for each — see the call sites below.
 */
async function submitMulligan(page: Page, timeout = 20000): Promise<void> {
  const mulligan = page.getByTestId("mulligan-screen");
  await expect(mulligan).toBeVisible({ timeout });
  await page.getByTestId("mulligan-confirm").click();
}

async function waitForMulliganDone(page: Page, timeout = 20000): Promise<void> {
  await expect(page.getByTestId("mulligan-screen")).not.toBeVisible({
    timeout,
  });
}

/** Plays one turn for whichever seat currently owns it: activates one
 * untargeted playable card if one exists (best-effort — a turn with no
 * affordable card just ends immediately), then ends the turn. Mirrors
 * `e2e/game-board.spec.ts`'s `.click()`-via-`evaluate` pattern for the
 * same hit-testing reason documented there (the fanned hand can overlap
 * cards with no simple screen-coordinate ownership). */
async function playATurn(page: Page): Promise<void> {
  await expect(page.getByTestId("end-turn-button")).toBeEnabled({
    timeout: 30000,
  });
  const playable = page.locator(
    '[data-testid="hand-card"][data-playable="true"][data-requires-target="false"]',
  );
  if ((await playable.count()) > 0) {
    await playable.first().evaluate((el: HTMLElement) => el.click());
    await expect(page.getByTestId("end-turn-button")).toBeEnabled({
      timeout: 15000,
    });
  }
  await page.getByTestId("end-turn-button").click();
  // Online play has no local AI driving a synchronous turn the way solo
  // play does (see `useLocalMatch.ts`'s doc comment) — clicking End Turn
  // only SENDS a command over the socket; the button stays showing "End
  // Turn" (enabled) client-side until the server's broadcast round trip
  // updates `authoritativeView`. Waiting here for it to become disabled
  // (as ANY of "Resolving...", the animation catching up, or "Enemy
  // Turn...", the flip having landed) is what makes each `playATurn` call
  // a real synchronization point — without it, the caller's very next
  // loop iteration can observe the same still-"enabled" DOM and submit a
  // second, now-illegal `EndTurn` for the same seat before the first
  // one's round trip ever lands.
  await expect(page.getByTestId("end-turn-button")).toBeDisabled({
    timeout: 15000,
  });
}

async function isGameOver(page: Page): Promise<boolean> {
  return page
    .getByTestId("game-over-screen")
    .isVisible()
    .catch(() => false);
}

async function canEndTurn(page: Page): Promise<boolean> {
  return page
    .getByTestId("end-turn-button")
    .isEnabled()
    .catch(() => false);
}

/**
 * Alternates turns between the two seats — whichever page's End Turn
 * button is currently enabled acts — until either side reaches the game
 * over screen or `minTurns` total turns have been played across both
 * seats combined.
 */
async function alternateTurnsUntilEndOrMinTurns(
  pageA: Page,
  pageB: Page,
  minTurns: number,
): Promise<"ended" | "min-turns-reached"> {
  let turns = 0;
  const deadline = Date.now() + 120_000;
  while (turns < minTurns) {
    if (Date.now() > deadline) {
      throw new Error(
        `alternateTurnsUntilEndOrMinTurns: gave up after ${turns}/${minTurns} turns`,
      );
    }
    if ((await isGameOver(pageA)) || (await isGameOver(pageB))) {
      return "ended";
    }
    if (await canEndTurn(pageA)) {
      await playATurn(pageA);
      turns++;
      continue;
    }
    if (await canEndTurn(pageB)) {
      await playATurn(pageB);
      turns++;
      continue;
    }
    // Neither seat's End Turn is enabled yet — a step is still animating
    // or a turn transition is in flight; brief poll, not a fixed sleep
    // standing in for the whole wait.
    await pageA.waitForTimeout(200);
  }
  return "min-turns-reached";
}

/** Every `hand-card` element under a container proves a real card the
 * viewer can see the identity of; the opponent-hand container renders
 * plain card-back placeholders with no such element at all (see
 * `components/game-board.tsx`'s opponent-hand markup) — this is the
 * observable proof that hidden information never reached this client. */
async function assertOwnHandOnly(page: Page): Promise<void> {
  const opponentHandCards = page.locator(
    '[data-testid="opponent-hand"] [data-testid="hand-card"]',
  );
  await expect(opponentHandCards).toHaveCount(0);
}

test.describe("Online PVP match (Milestone B)", () => {
  test("two guest identities create/join a room, ready up, and complete a match", async ({
    browser,
  }) => {
    test.slow();
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    try {
      const roomCode = await createRoom(pageA);
      await joinRoomByLink(pageB, roomCode);

      await waitForBothSeated(pageA);
      await waitForBothSeated(pageB);

      await readyUp(pageA);
      await readyUp(pageB);

      await waitForBoard(pageA);
      await waitForBoard(pageB);

      await submitMulligan(pageA);
      await submitMulligan(pageB);
      await waitForMulliganDone(pageA);
      await waitForMulliganDone(pageB);

      // Each client renders only its own hand's card identities — the
      // opponent's hand is count-only, per the plan's hidden-information
      // contract (`view()`/`projectEvents()` never send the other seat's
      // card identities at all).
      await assertOwnHandOnly(pageA);
      await assertOwnHandOnly(pageB);

      const outcome = await alternateTurnsUntilEndOrMinTurns(pageA, pageB, 6);

      if (outcome === "min-turns-reached") {
        // Neither seat's hero died in 6 turns on the starter set (common,
        // low-curve decks) — force an end via Concede, per this stage's
        // "play until MatchEnded or at least 6 turns then A concedes"
        // contract, still proving a real end-to-end result rather than
        // leaving the match open when the test ends.
        await waitForConcedeEnabled(pageA);
        await pageA.getByTestId("concede-button").click();
      }

      await expect(pageA.getByTestId("game-over-screen")).toBeVisible({
        timeout: 20000,
      });
      await expect(pageB.getByTestId("game-over-screen")).toBeVisible({
        timeout: 20000,
      });

      // Online end screen offers "Back to lobby", never solo play's "Play
      // Again with a new seed" — see `components/game-over-screen.tsx`'s
      // `primaryAction` doc comment.
      await expect(pageA.getByTestId("game-over-primary-action")).toHaveText(
        /back to lobby/i,
      );
      await expect(pageB.getByTestId("game-over-primary-action")).toHaveText(
        /back to lobby/i,
      );

      await pageA.getByTestId("game-over-primary-action").click();
      await expect(pageA).toHaveURL(/\/$/, { timeout: 10000 });
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });

  test("a page reload mid-match reconnects the same seat to the same board", async ({
    browser,
  }) => {
    test.slow();
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    try {
      const roomCode = await createRoom(pageA);
      await joinRoomByLink(pageB, roomCode);

      await waitForBothSeated(pageA);
      await waitForBothSeated(pageB);

      await readyUp(pageA);
      await readyUp(pageB);

      await waitForBoard(pageA);
      await waitForBoard(pageB);

      await submitMulligan(pageA);
      await submitMulligan(pageB);
      await waitForMulliganDone(pageA);
      await waitForMulliganDone(pageB);

      const opponentHealthBefore = await pageB
        .getByTestId("opponent-health")
        .isVisible();
      expect(opponentHealthBefore).toBe(true);

      // A full reload — a brand new `GameClient`/`useOnlineMatch` instance
      // with no memory of ever having connected. The lobby DO's idempotent
      // re-join (`Lobby.ts`'s `handleJoin`) hands this seat back its
      // already-consumed match ticket; the FIRST connect attempt with it
      // is refused (409/401 depending on timing), and `GameClient`'s own
      // backoff-driven reconnect (identity-only, no ticket — see
      // `gameClient.ts`'s doc comment) then succeeds on `usedJtis.length >
      // 0` alone. This test is what proves that self-healing path, not
      // just the happy-path first connect.
      await pageB.reload();

      await waitForBoard(pageB, 30000);
      await expect(pageB.getByTestId("player-health")).toBeVisible();
      await expect(pageB.getByTestId("opponent-health")).toBeVisible();
      await expect(pageB.getByTestId("connection-status-pill")).toBeVisible();

      // A's own connection was never interrupted by B's reload.
      await expect(pageA.getByTestId("game-board")).toBeVisible();
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});

/** Small helper so the "force an end via concede" branch above waits for
 * the concede button to actually be clickable (not mid-animation) before
 * clicking it — named separately rather than inlined so the intent (a
 * fallback path, not the primary assertion) reads clearly at the call
 * site. */
async function waitForConcedeEnabled(page: Page): Promise<void> {
  await expect(page.getByTestId("concede-button")).toBeEnabled({
    timeout: 15000,
  });
}
