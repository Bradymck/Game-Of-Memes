import { test, expect, type Page } from "@playwright/test";

/**
 * Engine-driven solo flow, per Phase 3 stage 3b: the pre-match screen ->
 * starter deck (no wallet) -> mulligan -> the real board driven by
 * `apps/web/lib/localMatch.ts`. First player is a seeded coin flip in the
 * new engine (not always the human, unlike the deleted `game-context.tsx`),
 * so every helper here waits on OBSERVABLE state (the End Turn button's
 * enabled/disabled state, a card's own `data-playable` attribute) rather
 * than assuming who goes first or what's in a random starting hand.
 */

async function startMatchWithStarterDeck(page: Page) {
  await page.goto("/");
  const startButton = page.getByTestId("play-starter-deck-button");
  await expect(startButton).toBeVisible();
  await startButton.click();
  await expect(page.getByTestId("game-board")).toBeVisible();
}

async function confirmMulligan(page: Page, timeout = 15000) {
  const mulligan = page.getByTestId("mulligan-screen");
  await expect(mulligan).toBeVisible({ timeout });
  await page.getByTestId("mulligan-confirm").click();
  await expect(mulligan).not.toBeVisible({ timeout });
}

/** Waits out however much of the opening turn belongs to the AI (a seeded
 * coin flip decides who goes first) so the End Turn button is enabled —
 * i.e. it's actually the human's turn — before a test proceeds. */
async function waitForHumanTurn(page: Page, timeout = 20000) {
  await expect(page.getByTestId("end-turn-button")).toBeEnabled({ timeout });
}

test.describe("Pre-match screen", () => {
  test("shows the starter-deck button and a three-way difficulty selector with no wallet", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(page.getByTestId("play-starter-deck-button")).toBeVisible();

    const difficultySelector = page.getByTestId("difficulty-selector");
    await expect(difficultySelector).toBeVisible();
    await expect(
      difficultySelector.getByRole("button", { name: /easy/i }),
    ).toBeVisible();
    await expect(
      difficultySelector.getByRole("button", { name: /normal/i }),
    ).toBeVisible();
    await expect(
      difficultySelector.getByRole("button", { name: /hard/i }),
    ).toBeVisible();
  });

  test("does not offer the collection or built-deck options without a wallet session", async ({
    page,
  }) => {
    await page.goto("/");
    // "Play with my collection" is always offered (it prompts login on
    // click), but nothing should silently assume a wallet is connected —
    // the built-deck option only appears once one has actually been built.
    await expect(page.getByTestId("play-built-deck-button")).toHaveCount(0);
  });
});

test.describe("Solo match on the engine", () => {
  test("starting a match shows the mulligan screen, then the live board after confirming", async ({
    page,
  }) => {
    await startMatchWithStarterDeck(page);
    await confirmMulligan(page);

    await expect(page.getByTestId("player-field")).toBeVisible();
    await expect(page.getByTestId("opponent-field")).toBeVisible();
  });

  test("hero health and mana are visible", async ({ page }) => {
    await startMatchWithStarterDeck(page);
    await confirmMulligan(page);

    const playerHealth = page.getByTestId("player-health");
    const opponentHealth = page.getByTestId("opponent-health");
    const playerMana = page.getByTestId("player-mana");

    await expect(playerHealth).toBeVisible();
    await expect(opponentHealth).toBeVisible();
    await expect(playerMana).toBeVisible();

    // Starting hero health is DEFAULT_RULESET.startingHealth (30).
    await expect(playerHealth).toContainText("30");
    await expect(opponentHealth).toContainText("30");
  });

  test("player and opponent fields and hand are visible", async ({ page }) => {
    await startMatchWithStarterDeck(page);
    await confirmMulligan(page);

    await expect(page.getByTestId("player-field")).toBeVisible();
    await expect(page.getByTestId("opponent-field")).toBeVisible();
    await expect(page.getByTestId("player-hand")).toBeVisible();
    await expect(page.getByTestId("opponent-hand")).toBeVisible();
  });

  test("End Turn passes the turn to the AI and back", async ({ page }) => {
    test.slow();
    await startMatchWithStarterDeck(page);
    await confirmMulligan(page);
    await waitForHumanTurn(page);

    const endTurnButton = page.getByTestId("end-turn-button");
    await expect(endTurnButton).toContainText(/End Turn/i);

    await endTurnButton.click();
    // Immediately after clicking, it's no longer the human's turn. The
    // AI's ENTIRE turn is driven synchronously the moment this click's
    // command is applied (see localMatch.ts), so from here until that
    // whole turn finishes ANIMATING, the board shows "Resolving..." —
    // never "Enemy Turn...", which would require a moment where it's the
    // AI's turn but nothing is left mid-animation, and this solo match
    // never actually has one (see game-board.tsx's own comment on this).
    await expect(endTurnButton).toBeDisabled();
    await expect(endTurnButton).toContainText(/Resolving/i);

    // The AI's whole turn plays out through the animation queue, then
    // control returns to the human — proving the full round trip.
    await expect(endTurnButton).toBeEnabled({ timeout: 20000 });
    await expect(endTurnButton).toContainText(/End Turn/i);
  });

  test("End Turn is disabled immediately on click, not just once the AI's turn becomes visible", async ({
    page,
  }) => {
    // Regression test for finding 1: clicking End Turn used to leave the
    // button enabled (and the whole board clickable) for as long as the
    // DISPLAYED view hadn't yet caught up to the authoritative "it's the
    // AI's turn now" state — up to a full animation step's duration (the
    // turn-banner alone holds 1000ms) — even though the authoritative
    // match had already fully resolved the human's command (and, since
    // LocalMatch.submit drives the AI's entire turn synchronously, quite
    // possibly the AI's whole turn too). A second click in that window
    // could submit a command against a board state the player was never
    // shown. The fix gates on `animation.resolving`, which flips
    // SYNCHRONOUSLY in the same tick as the click — a tight (250ms, well
    // under one animation step) timeout here would catch a regression
    // back to the old behavior, where the button stayed responsive for
    // ~1000ms+ after the click.
    await startMatchWithStarterDeck(page);
    await confirmMulligan(page);
    await waitForHumanTurn(page);

    const endTurnButton = page.getByTestId("end-turn-button");
    const board = page.getByTestId("game-board");

    await endTurnButton.click();
    await expect(endTurnButton).toBeDisabled({ timeout: 250 });
    await expect(board).toHaveAttribute("data-resolving", "true", {
      timeout: 250,
    });
    await expect(page.getByTestId("board-resolving-indicator")).toBeVisible({
      timeout: 250,
    });
  });

  test("a playable card can be played by click", async ({ page }) => {
    // Deliberately NOT test.slow() here: this test's own retry loop below
    // is already bounded to finish well inside the default timeout under
    // normal conditions. Keeping the default (rather than tripling it)
    // means that if a single attempt's tab genuinely hangs (observed on
    // this development machine under heavy host CPU contention — a
    // `next start` production server has no HMR/compile-on-demand path to
    // blame, so it isn't the Phase 3 dev-server flake this suite's other
    // comments describe), Playwright's own `retries` gets a brand new page
    // (a fresh renderer process) sooner rather than waiting out a long
    // timeout on an already-wedged one.

    // The opening hand (mana 1) doesn't always have an affordable card —
    // rather than clicking End Turn repeatedly within ONE match to wait
    // for more mana (which submits many commands through the same running
    // match in quick succession, exercising the AI-turn pipeline far more
    // than a real player's pace ever would), each retry here starts a
    // BRAND NEW match with a fresh random seed and checks its own opening
    // hand once. Common starter cards costing 1 mana are common enough
    // that a handful of fresh hands makes finding one this way both fast
    // and reliable. Each attempt gets a short (not the usual 20s) turn
    // timeout and is abandoned in favor of a genuinely fresh page/match on
    // any failure — including an unlucky hand OR a slow/stalled turn
    // transition — rather than waiting out a single attempt that might
    // never resolve.
    //
    // `data-requires-target="false"` specifically: a targeted card (a
    // spell/battlecry needing a chosen target) is still "playable" but a
    // single click on it only ENTERS targeting mode (see game-board.tsx) —
    // it doesn't resolve by itself, so it wouldn't produce the board/hand
    // change this test asserts on below without a second click on a
    // target. Restricting to untargeted cards keeps this test about "a
    // card can be played by click", not the separate targeting-mode flow
    // (covered at the unit level by lib/__tests__/targeting.test.ts).
    //
    // `.last()` is an arbitrary but consistent choice among possibly
    // several matches — see the comment further down for why the actual
    // click doesn't rely on this one being visually on top.
    const playableCardLocator = page.locator(
      '[data-testid="hand-card"][data-playable="true"][data-requires-target="false"]',
    );
    let found = false;
    for (let attempt = 0; attempt < 6 && !found; attempt++) {
      found = await (async () => {
        await startMatchWithStarterDeck(page);
        await confirmMulligan(page, 4000);
        await waitForHumanTurn(page, 4000);
        return playableCardLocator.last().isVisible();
      })().catch(() => false);
    }

    expect(
      found,
      "expected at least one fresh opening hand with a playable card",
    ).toBe(true);

    const fieldBefore = await page
      .getByTestId("player-field")
      .locator("[data-testid='minion']")
      .count();
    // The SPECIFIC card's own instanceId, not just a hand-size count: a
    // 1-mana starter spell that draws a card (e.g. "Quickdraw") leaves the
    // hand exactly the same SIZE (one card played out, one drawn in) while
    // still very much having been played — a plain before/after count
    // comparison can't tell those two situations apart and would falsely
    // report no effect. Tracking this exact card's id sidesteps that
    // entirely: it must be gone from the hand once played, regardless of
    // anything else the play drew or summoned.
    const playedInstanceId = await playableCardLocator
      .last()
      .getAttribute("data-instance-id");
    expect(playedInstanceId).not.toBeNull();

    // The fanned hand (draggable-hand.tsx) overlaps cards by plain DOM
    // order (no z-index at rest; each card is individually rotated around
    // a pivot point well below itself, so a covering neighbor's exact
    // screen position isn't simple geometry either), so the one matching
    // card can easily sit under several non-matching ones. A real player
    // resolves this by hovering — hand-card.tsx elevates whichever card
    // the cursor is over — but a COORDINATE-based Playwright action
    // (`click`, `hover`, with or without `force`) still hit-tests at that
    // screen position first, which can resolve to the covering neighbor
    // instead of this element, even with `force: true` (force only skips
    // Playwright's OWN pre-action check, not real hit-testing). Calling
    // the DOM element's own `.click()` directly sidesteps hit-testing
    // entirely — no coordinates involved, so no neighbor can intercept it
    // — and still dispatches a real "click" event that React's onClick
    // handles normally (no prior mousedown fires, so hand-card.tsx's own
    // drag-vs-click guard never sees `isDragging: true`).
    await playableCardLocator.last().evaluate((el: HTMLElement) => el.click());

    // Either the board grew (a Creature was summoned) or THIS SPECIFIC
    // card left the hand (a Spell/Artifact resolved) — either way, the
    // click had an observable effect on the authoritative match. Checking
    // the specific instanceId (not just the hand's overall size) is
    // deliberate: a card whose own effect draws a replacement (e.g. the
    // starter set's "Quickdraw") leaves the hand exactly the same SIZE
    // even though it was genuinely played.
    await expect
      .poll(
        async () => {
          const fieldAfter = await page
            .getByTestId("player-field")
            .locator("[data-testid='minion']")
            .count();
          const stillInHand = await page
            .locator(
              `[data-testid="hand-card"][data-instance-id="${playedInstanceId}"]`,
            )
            .count();
          return fieldAfter > fieldBefore || stillInHand === 0;
        },
        { timeout: 10000 },
      )
      .toBe(true);
  });

  test("conceding ends the match immediately with a defeat screen", async ({
    page,
  }) => {
    test.slow();
    await startMatchWithStarterDeck(page);
    await confirmMulligan(page);
    await waitForHumanTurn(page);

    await page.getByTestId("concede-button").click();

    const gameOver = page.getByTestId("game-over-screen");
    await expect(gameOver).toBeVisible({ timeout: 10000 });
    await expect(gameOver).toContainText(/DEFEAT/i);
    await expect(gameOver).toContainText(/Conceded/i);
  });
});
