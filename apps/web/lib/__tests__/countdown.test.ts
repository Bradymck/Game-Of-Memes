import { describe, expect, it } from "vitest";
import { formatCountdownMs, formatDeadline } from "../countdown";

describe("formatCountdownMs", () => {
  it("formats whole minutes and seconds", () => {
    expect(formatCountdownMs(75_000)).toBe("1:15");
    expect(formatCountdownMs(60_000)).toBe("1:00");
    expect(formatCountdownMs(5_000)).toBe("0:05");
  });

  it("floors partial seconds rather than rounding up", () => {
    expect(formatCountdownMs(1_999)).toBe("0:01");
    expect(formatCountdownMs(999)).toBe("0:00");
  });

  it("clamps negative durations to 0:00 rather than going negative", () => {
    expect(formatCountdownMs(-5_000)).toBe("0:00");
  });

  it("pads seconds to two digits but not minutes", () => {
    expect(formatCountdownMs(9_000)).toBe("0:09");
    expect(formatCountdownMs(605_000)).toBe("10:05");
  });
});

describe("formatDeadline", () => {
  it("returns null when there is no active deadline", () => {
    expect(formatDeadline(null, Date.now())).toBeNull();
  });

  it("formats the remaining time between now and the deadline", () => {
    const now = 1_000_000;
    expect(formatDeadline(now + 30_000, now)).toBe("0:30");
  });

  it("clamps to 0:00 once the deadline has passed", () => {
    const now = 1_000_000;
    expect(formatDeadline(now - 10_000, now)).toBe("0:00");
  });
});
