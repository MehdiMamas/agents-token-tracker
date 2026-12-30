// Machines rules from v4 SpecUiB1 and GenUiD5 (machines/model.ts): state, labels, order.
import { describe, expect, it } from "vitest";
import { activeText, agoText, machineRows, machineState, personLabel } from "../../src/lib/machines-view";

const NOW = Date.parse("2026-11-27T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const H = 3600_000;

describe("machine state", () => {
  it("live under 6 h, stale under 72 h, else off, unreadable is off", () => {
    expect(machineState(ago(5 * H), NOW)).toBe("live");
    expect(machineState(ago(6 * H), NOW)).toBe("stale");
    expect(machineState(ago(71 * H), NOW)).toBe("stale");
    expect(machineState(ago(72 * H), NOW)).toBe("off");
    expect(machineState("nope", NOW)).toBe("off");
    expect(machineState(null, NOW)).toBe("off");
  });
});
describe("labels", () => {
  it("person", () => {
    expect([personLabel("unknown-2", {}), personLabel("unknown", {}), personLabel("zed", { zed: "Zed Z" }), personLabel("sam", {})]).toEqual(["Person 2", "Someone", "Zed Z", "Sam"]);
  });
  it("active hours", () => {
    expect([activeText(0), activeText(null), activeText(45.4), activeText(390), activeText(600), activeText(1680)]).toEqual(["0 h", "0 h", "45 min", "6.5 h", "10 h", "28 h"]);
  });
  it("ago", () => {
    expect([agoText(ago(10_000), NOW), agoText(ago(90_000), NOW), agoText(ago(7 * H), NOW), agoText(ago(24 * 24 * H), NOW), agoText(null, NOW)]).toEqual(["just now", "1 min ago", "7 h ago", "24 days ago", "never"]);
  });
});
describe("row order", () => {
  const pc = (name: string, v: string, h: number) => ({ pc: name, person: "a", client_version: v, last_upload_at: ago(h * H), last_usage_at: null, last_limits_at: null, account: null, account_email: null, account_changed_at: null, prev_account_email: null });
  it("off, stale, live; outdated first within a state; then newest upload", () => {
    const rows = machineRows([pc("live-new", "1.2.0", 1), pc("live-old", "1.2.0", 2), pc("live-outdated", "1.1.0", 3), pc("stale", "1.2.0", 10), pc("off", "1.2.0", 100)], [{ pc: "stale", tokens: 5, active_minutes: 9 }], "1.2.0", NOW);
    expect(rows.map((r) => r.pc)).toEqual(["off", "stale", "live-outdated", "live-new", "live-old"]);
    expect(rows[1]).toMatchObject({ tokens: 5, minutes: 9 });
    expect(rows[2].outdated).toBe(true);
  });
});
