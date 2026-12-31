import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MulliganScreen } from "../mulligan-screen";
import type { HandCardViewModel } from "@/lib/viewModels";

function card(overrides: Partial<HandCardViewModel> = {}): HandCardViewModel {
  return {
    instanceId: "c1",
    definitionId: "def1",
    name: "Test Card",
    image: "/placeholder.svg",
    ticker: "$TEST",
    manaCost: 2,
    type: "Creature",
    attack: 2,
    health: 2,
    rarity: "common",
    canPlay: true,
    requiresTarget: false,
    ...overrides,
  };
}

describe("MulliganScreen", () => {
  it("renders every hand card's name and a Confirm button when not waiting", () => {
    const hand = [
      card({ instanceId: "a", name: "Pocket Pup" }),
      card({ instanceId: "b", name: "Gutter Slime" }),
    ];
    const html = renderToStaticMarkup(
      <MulliganScreen hand={hand} waiting={false} onConfirm={() => {}} />,
    );

    expect(html).toContain("Pocket Pup");
    expect(html).toContain("Gutter Slime");
    expect(html).toContain("Confirm");
    expect(html).not.toContain("Starting...");
  });

  it("shows a waiting state and disables the confirm button once the human has mulliganed", () => {
    const html = renderToStaticMarkup(
      <MulliganScreen hand={[card()]} waiting onConfirm={() => {}} />,
    );

    expect(html).toContain("Starting...");
    const buttonMatch = html.match(
      /<button[^>]*data-testid="mulligan-confirm"[^>]*>/,
    );
    expect(buttonMatch).not.toBeNull();
    expect(buttonMatch![0]).toMatch(/disabled/);
  });

  // N2 (phase 3 review): a second Confirm click during the opening
  // animation used to be able to reach `onConfirm` while `waiting`
  // (derived from the animation-lagged `view`) hadn't caught up yet,
  // producing a spurious "ANIMATING" rejection toast. `resolving` closes
  // that window independently of `waiting`/the lagged view.
  it("disables the confirm button while resolving, even when waiting is false", () => {
    const html = renderToStaticMarkup(
      <MulliganScreen
        hand={[card()]}
        waiting={false}
        resolving
        onConfirm={() => {}}
      />,
    );

    const buttonMatch = html.match(
      /<button[^>]*data-testid="mulligan-confirm"[^>]*>/,
    );
    expect(buttonMatch).not.toBeNull();
    expect(buttonMatch![0]).toMatch(/disabled/);
  });

  it("does not disable confirm when resolving is omitted (defaults to not-resolving)", () => {
    const html = renderToStaticMarkup(
      <MulliganScreen hand={[card()]} waiting={false} onConfirm={() => {}} />,
    );

    const buttonMatch = html.match(
      /<button[^>]*data-testid="mulligan-confirm"[^>]*>/,
    );
    expect(buttonMatch).not.toBeNull();
    expect(buttonMatch![0]).not.toMatch(/disabled/);
  });

  it("renders one toggle card per hand card, defaulting to Keep", () => {
    const hand = [
      card({ instanceId: "a" }),
      card({ instanceId: "b" }),
      card({ instanceId: "c" }),
    ];
    const html = renderToStaticMarkup(
      <MulliganScreen hand={hand} waiting={false} onConfirm={() => {}} />,
    );

    const matches = html.match(/data-testid="mulligan-card"/g) ?? [];
    expect(matches).toHaveLength(3);
    expect(html.match(/>Keep</g) ?? []).toHaveLength(3);
    expect(html).not.toContain(">Replace<");
  });
});
