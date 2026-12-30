import { expect, it, vi } from "vitest";
import { cachedCard, cardKey, isFresh } from "@/lib/card-cache";
import { loadCalibrations } from "@/lib/dashboard-data";
import { wireWindow } from "@/lib/dashboard-wire";
import { query } from "@/lib/db";
import { ingestUpload, normalize } from "@/lib/ingest";
import { loadLimitReadings } from "@/lib/limit-readings";
import { limitHistory, limitsData, recentResets, recordReset } from "@/lib/limits";
import { loadMachineTools } from "@/lib/machine-tools";
import { pulseVersion } from "@/lib/pulse";
import { ingestLogs } from "@/lib/tool-logs";
import { accountOf, CODEX } from "@/lib/tools";
import { freshDb, msg } from "./helpers-seed";

const account = "a".repeat(32), other = "b".repeat(32), pc = "one";
const at = (minutes: number) => Date.parse("2025-04-02T09:00:00Z") / 1000 + minutes * 60;
const iso = (minutes: number) => new Date(at(minutes) * 1000).toISOString();
const now = new Date(iso(200));
const sample = (minute: number, used_pct = 25, window = "seven_day") =>
  ({ window, used_pct, captured_at: at(minute), resets_at: at(window === "seven_day" ? 3_600 : 260) });
const send = (body: object) => ingestUpload("demo", { pc, account, ...body });
const current = async (id = account) => (await limitsData(id, now)).map(wireWindow);
const original = async () => ({
  graph: await loadLimitReadings(account, { from: "2025-04-02", to: "2025-04-02", by: "hour", tz: "UTC", note: null }, null, now),
  resets: await recentResets(account, now),
  history: await limitHistory(account, "seven_day", iso(-60), iso(200), now),
  calibration: await loadCalibrations(account, "seven_day", iso(-60), iso(200), null),
});

it("moves only the last check, without changing historical samples, resets or calibration", async () => {
  await freshDb();
  await msg({ id: "a", sid: "s", person: "demo", pc, account, ts: iso(-20), cost: 4 });
  await msg({ id: "b", sid: "s", person: "demo", pc, account, ts: iso(60), cost: 1 });
  await send({ limits: [sample(0), sample(0, 12, "five_hour")] }); // older plugin
  await recordReset(account, { at: iso(-7200), source: "manual" });
  const before = await original();
  expect(before.resets).toHaveLength(1);
  expect(before.graph).toHaveLength(2);
  expect(before.calibration).toHaveLength(1);
  const windows = await current(), pulse = await pulseVersion(null, account);
  for (let t = 10; t <= 190; t += 10) await send({ limit_checks: [sample(t)] });
  const updated = await pulseVersion(null, account);
  expect(updated).not.toBe(pulse);
  await send({ limit_checks: [sample(100), sample(170)] });
  expect(await pulseVersion(null, account)).toBe(updated);
  await send({ limits: [sample(0)] }); // retry of the original upload
  expect(await current()).toEqual(windows.map(w => w.name === "seven_day" ? { ...w, checkedAt: iso(190) } : w));
  expect(await original()).toEqual(before);
  expect(await query("select count(*)::int n from limit_snapshots")).toEqual([{ n: 2 }]);
  expect(await loadMachineTools(null)).toEqual([{ pc, tool: "claude", reading: iso(190), uploaded: expect.any(String), oldest: iso(-20) }]);
  expect(isFresh("machine-tools", "", at(0) * 1000, at(1) * 1000)).toBe(false);
});

it("requires the same account, uploader, device, window, percentage and reset, even on late delivery", async () => {
  await freshDb();
  await send({ limits: [sample(0)] });
  await send({ account: other, limits: [sample(0)] });
  await send({ pc: "two", limits: [sample(20)] });
  await send({ limit_checks: [sample(130), sample(50)] });
  expect((await current())[1]).toMatchObject({ fromPc: pc, checkedAt: iso(130), capturedAt: iso(0) });
  expect((await current(other))[1]).not.toHaveProperty("checkedAt");
  expect((await loadMachineTools(null)).find(r => r.pc === "two")?.reading).toBe(iso(20));
  expect(() => normalize("demo", { pc, limit_checks: [sample(150)] })).toThrow(/account/);
  await expect(ingestUpload("other", { pc, account, limit_checks: [sample(150)] })).rejects.toThrow(/belongs/);
  await send({ limit_checks: [sample(150, 26), sample(160, 25, "five_hour"), { ...sample(170), resets_at: at(3_601) }, sample(3_600)] });
  await send({ limits: [sample(80)] });
  expect((await current())[1]).toMatchObject({ checkedAt: iso(130), capturedAt: iso(0) });
  await send({ limits: [sample(140, 27)] });
  await send({ limit_checks: [sample(190)] }); // old percentage cannot freshen the changed sample
  expect((await current())[1]).toMatchObject({ pct: 27, capturedAt: iso(140) });
  expect((await current())[1]).not.toHaveProperty("checkedAt");
  expect(await query("select count(*)::int n from limit_snapshots where checked_at is not null")).toEqual([{ n: 1 }]);
});

it("returns the stored answer while a slow recompute runs and serves the new check on reread", async () => {
  await freshDb();
  for (const route of ["dashboard", "machine-tools"]) {
    const key = cardKey(route, "demo", "");
    await query(`insert into card_cache (key, route, person, input, body, computed_at, read_at)
      values ($1, $2, 'demo', '', '{}', now() - interval '5 minutes', now())`, [key, route]);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const read = () => cachedCard(route, "demo", "", async () => {
      await blocked;
      return { checkedAt: iso(190) };
    });
    expect(await read()).toEqual({ body: "{}", stale: true });
    release();
    await vi.waitFor(async () => {
      const card = await read();
      expect(card.stale).toBe(false);
      expect(JSON.parse(card.body)).toEqual({ checkedAt: iso(190) });
    });
  }
});

it("keeps Codex checks separate from Claude and from other Codex window lengths", async () => {
  await freshDb();
  const raw = "d".repeat(64), id = accountOf(CODEX, raw);
  const row = (minute: number, window_minutes: number) => ({ window_minutes, used_pct: 0, captured_at: at(minute), resets_at: at(250) });
  const post = (body: object) => ingestLogs("demo", { pc, account: raw, ...body }, CODEX);
  await send({ limits: [sample(0)] });
  await post({ limits: [row(0, 300), row(0, 240)] });
  const claude = await pulseVersion(null, account), codex = await pulseVersion(null, id);
  await post({ limit_checks: [row(10, 300), row(185, 240)] });
  expect(await pulseVersion(null, id)).not.toBe(codex);
  expect(await pulseVersion(null, account)).toBe(claude);
  await post({ limit_checks: [row(180, 300), row(15, 240)] });
  await post({ limits: [row(0, 300)] }); // old plugin replay also preserves a later check
  expect(await current(id)).toMatchObject([
    { name: "min_240", pct: 0, capturedAt: iso(0), checkedAt: iso(185) },
    { name: "five_hour", pct: 0, capturedAt: iso(0), checkedAt: iso(180) },
  ]);
  expect((await current())[1]).not.toHaveProperty("checkedAt");
  expect(await loadMachineTools(null)).toMatchObject([
    { tool: "claude", reading: iso(0), oldest: iso(0) },
    { tool: "codex", reading: iso(185), oldest: iso(0) },
  ]);
});
