import { describe, expect, it } from "vitest";
import { HAND_CARD_WIDTH, computeHandPitch } from "../draggable-hand";

describe("computeHandPitch", () => {
  const CONTAINER_WIDTH = 384; // matches game-board.tsx's fixed w-96 hand container

  it("uses the max pitch (32px) for a small hand that already fits", () => {
    expect(computeHandPitch(CONTAINER_WIDTH, 4)).toBe(32);
  });

  it("shrinks the pitch so a 10-card hand's cards all fit inside the container", () => {
    const cardCount = 10;
    const pitch = computeHandPitch(CONTAINER_WIDTH, cardCount);

    const sidePadding = 10;
    const lastCardLeft = sidePadding + (cardCount - 1) * pitch;
    const lastCardRight = lastCardLeft + HAND_CARD_WIDTH;

    // Regression: with the old fixed 32px pitch, a 10-card hand's last
    // card would sit at left=298 (10 + 9*32), right edge 398 — already
    // past a 384px container before this fix.
    expect(lastCardRight).toBeLessThanOrEqual(CONTAINER_WIDTH);
    expect(pitch).toBeLessThan(32);
  });

  it("never returns a negative pitch even for a hand far larger than the container could ever comfortably hold", () => {
    expect(computeHandPitch(CONTAINER_WIDTH, 50)).toBeGreaterThanOrEqual(0);
  });

  it("returns the max pitch for a hand of 0 or 1 cards (nothing to fit)", () => {
    expect(computeHandPitch(CONTAINER_WIDTH, 0)).toBe(32);
    expect(computeHandPitch(CONTAINER_WIDTH, 1)).toBe(32);
  });
});
