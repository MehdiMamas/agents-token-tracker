"use client";
import { useSyncExternalStore } from "react";
import { useDash } from "@/components/dashboard/state";
import { DataHealth } from "@/components/machines/data-health";
import { Head, Loading, MachinesCard, PanelError, SHELL } from "@/components/machines/machines-card";
import { MachineTools } from "@/components/machines/machine-tools";
import { PowerCard } from "@/components/machines/power-card";

// Recompute age labels even when the dashboard and stored card are unchanged.
const minuteClock = (notify: () => void) => {
  const timer = setInterval(notify, 60_000);
  return () => clearInterval(timer);
};
export default function Machines() {
  const { data, error, refetch, local, viewOnly } = useDash();
  // Hydration-safe clock: the server renders with 0, the browser with the page clock.
  const now = useSyncExternalStore(minuteClock, () => Math.floor(Date.now() / 60_000) * 60_000, () => 0);
  if (!data) return error ? <section aria-label="Machines" className={SHELL}><Head title="Machines" /><PanelError what="the machines" message={error} onRetry={refetch} /></section> : <section aria-label="Machines" className={SHELL}><Head title="Machines" /><Loading /></section>;
  return (
    <div className="flex flex-col gap-4">
      <MachinesCard d={data} now={now} local={local || viewOnly} />
      <MachineTools key={data.generatedAt} d={data} now={now} />
      <DataHealth d={data} now={now} />
      <PowerCard now={now} />
    </div>
  );
}
