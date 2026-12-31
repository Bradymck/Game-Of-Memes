import { describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

import { toast } from "sonner";
import { showRejectionToast } from "../rejectionToast";

describe("showRejectionToast", () => {
  it("shows an error toast with the message as the title and the code as the description", () => {
    showRejectionToast({
      code: "INSUFFICIENT_MANA",
      message: "Not enough mana to play this card.",
    });

    expect(toast.error).toHaveBeenCalledWith(
      "Not enough mana to play this card.",
      { description: "INSUFFICIENT_MANA" },
    );
  });

  it("surfaces a client-only rejection code the same way as an engine error code", () => {
    showRejectionToast({
      code: "ANIMATING",
      message:
        "Still animating the previous turn: wait for it to finish before acting again.",
    });

    expect(toast.error).toHaveBeenCalledWith(
      "Still animating the previous turn: wait for it to finish before acting again.",
      { description: "ANIMATING" },
    );
  });
});
