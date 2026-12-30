type PcLike = { client_version?: string | null; last_upload_at?: string | null };
const SILENT_MS = 6 * 3600_000;

export function compareVersions(a?: string | null, b?: string | null): number {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const pa = a.split("."), pb = b.split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (parseInt(pa[i] ?? "0", 10) || 0) - (parseInt(pb[i] ?? "0", 10) || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}
export function newestVersion(pcs: PcLike[], server: string | null): string | null {
  let best = server;
  for (const p of pcs) if (p.client_version && compareVersions(p.client_version, best) > 0) best = p.client_version;
  return best;
}
export function pcFlags(pc: PcLike, newest: string | null, now: number) {
  const outdated = !!newest && compareVersions(pc.client_version, newest) < 0;
  const age = now - Date.parse(pc.last_upload_at ?? "");
  return { outdated, silentHours: age >= SILENT_MS ? Math.floor(age / 3600_000) : null };
}
export function newestUploadMs(pcs: PcLike[]): number | null {
  const ts = pcs.map((p) => Date.parse(p.last_upload_at ?? "")).filter(Number.isFinite);
  return ts.length ? Math.max(...ts) : null;
}
