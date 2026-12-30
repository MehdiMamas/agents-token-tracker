import { Button } from "@/components/ui/button";

export function CardError({ label, onRetry }: { label: string; onRetry: () => void }) {
  return (
    <section role="alert" aria-label={label} className="flex flex-col items-start gap-2 rounded-xl border bg-card p-4 sm:p-5">
      <p className="font-medium text-sm">Could not load this card.</p>
      <Button variant="outline" className="h-8" onClick={onRetry}>Retry</Button>
    </section>
  );
}
