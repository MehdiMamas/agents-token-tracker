const START = "2026-10-15";
export const routingWindow = (today: string) => (today >= START ? { from: START, to: today } : null);
export function versusBaseline(current: number, baseline: number) {
  const delta = current - baseline;
  return { delta, pct: baseline > 0 ? delta / baseline : null };
}
