import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach } from "vitest";
import { HandCard } from "../hand-card";
import type { HandCardViewModel } from "@/lib/viewModels";

afterEach(() => {
  cleanup();
});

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

describe("HandCard keyboard accessibility", () => {
  it("exposes role=button, is focusable, and activates on Enter when playable", () => {
    const onActivate = vi.fn();
    render(
      <HandCard
        card={card()}
        fanAngle={0}
        fanOffsetY={0}
        onActivate={onActivate}
      />,
    );

    const el = screen.getByTestId("hand-card");
    expect(el).toHaveAttribute("role", "button");
    expect(el).toHaveAttribute("tabindex", "0");
    expect(el).toHaveAttribute("aria-disabled", "false");
    expect(el.getAttribute("aria-label")).toContain("Test Card");
    expect(el.getAttribute("aria-label")).toContain("playable");

    fireEvent.keyDown(el, { key: "Enter" });
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it("activates on Space too", () => {
    const onActivate = vi.fn();
    render(
      <HandCard
        card={card()}
        fanAngle={0}
        fanOffsetY={0}
        onActivate={onActivate}
      />,
    );
    fireEvent.keyDown(screen.getByTestId("hand-card"), { key: " " });
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it("is not focusable and does not activate on Enter when not playable", () => {
    const onActivate = vi.fn();
    render(
      <HandCard
        card={card({ canPlay: false })}
        fanAngle={0}
        fanOffsetY={0}
        onActivate={onActivate}
      />,
    );

    const el = screen.getByTestId("hand-card");
    expect(el).toHaveAttribute("tabindex", "-1");
    expect(el).toHaveAttribute("aria-disabled", "true");
    expect(el.getAttribute("aria-label")).toContain("not playable");

    fireEvent.keyDown(el, { key: "Enter" });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("ignores keys other than Enter/Space", () => {
    const onActivate = vi.fn();
    render(
      <HandCard
        card={card()}
        fanAngle={0}
        fanOffsetY={0}
        onActivate={onActivate}
      />,
    );
    fireEvent.keyDown(screen.getByTestId("hand-card"), { key: "a" });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("shows why an unplayable card cannot be played and reports blocked clicks without activating", () => {
    const onActivate = vi.fn();
    const onBlockedActivate = vi.fn();
    render(
      <HandCard
        card={card({
          name: "Frostbolt",
          type: "Spell",
          manaCost: 3,
          canPlay: false,
          requiresTarget: true,
          unplayableReason: "Needs a minion on the board.",
        })}
        fanAngle={0}
        fanOffsetY={0}
        onActivate={onActivate}
        onBlockedActivate={onBlockedActivate}
      />,
    );

    const el = screen.getByTestId("hand-card");
    expect(screen.getByTestId("hand-card-unplayable-reason")).toHaveTextContent(
      "Needs a minion on the board.",
    );
    expect(el).toHaveAttribute("title", "Needs a minion on the board.");
    expect(el.getAttribute("aria-label")).toContain(
      "Needs a minion on the board.",
    );

    fireEvent.click(el);
    expect(onActivate).not.toHaveBeenCalled();
    expect(onBlockedActivate).toHaveBeenCalledWith(
      "Needs a minion on the board.",
    );
  });
});
