import { expect, it } from "vitest";
import { backName, weekArrows } from "@/components/shell/range-bar";
import { MAX_WEEK_SHIFT } from "@/lib/filters";

it("steps back from this week, forward from a past window and stops at both ends", () => {
  expect(weekArrows({ preset: "week" })).toEqual({ previous: true, next: false });
  expect(weekArrows({ preset: "week", period: 1, shift: -1 })).toEqual({ previous: true, next: true });
  expect(weekArrows({ preset: "week", shift: -MAX_WEEK_SHIFT })).toEqual({ previous: false, next: true });
  expect(weekArrows({ preset: "7" })).toEqual({ previous: true, next: true });
  expect(weekArrows({ from: "2026-10-04", to: "2026-10-15" }).next).toBe(true);
});

it("identifies the range to return to after opening a day", () => {
  expect(backName({ preset: "week", shift: -2 })).toBe("week window");
  expect(backName({ preset: "week", shift: -1, period: 2 })).toBe("reset period");
  expect(backName({ preset: "5h" })).toBe("5-hour window");
  expect(backName({ preset: "1" })).toBe("today");
  expect(backName({ preset: "7" })).toBe("last 7 days");
});
