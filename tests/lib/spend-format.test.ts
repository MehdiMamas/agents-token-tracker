import { expect, it } from "vitest";
import { duration } from "../../src/lib/spend-format";

const start = "2026-01-01T23:59:00Z";

it("keeps missing or inconsistent times distinct from a zero-length session", () => {
  expect(duration(null, start)).toBe("-");
  expect(duration(start, null)).toBe("-");
  expect(duration(start, "invalid")).toBe("-");
  expect(duration(start, "2026-01-01T23:58:59Z")).toBe("-");
  expect(duration(start, start)).toBe("0s");
});

it("shows short sessions without changing minute and hour formatting", () => {
  expect(duration(start, "2026-01-01T23:59:00.500Z")).toBe("<1s");
  expect(duration(start, "2026-01-01T23:59:15Z")).toBe("15s");
  expect(duration(start, "2026-01-01T23:59:59Z")).toBe("59s");
  expect(duration(start, "2026-01-02T00:00:00Z")).toBe("1m");
  expect(duration(start, "2026-01-02T01:04:00Z")).toBe("1h 05m");
});
