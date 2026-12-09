import Link from "next/link";
import type { WatchState } from "@/lib/watch";

export function HeadsUp({ watch }: { watch: WatchState }) {
  if (watch.alerts.length === 0) return null;
  return (
    <section aria-labelledby="heads-up-heading" className="mt-4 rounded-2xl border border-amber/60 bg-panel p-4">
      <p id="heads-up-heading" className="text-xs uppercase tracking-wide text-amber">
        Heads up
      </p>
      <ul className="mt-2 flex flex-col gap-1">
        {watch.alerts.map((alert) => (
          <li key={alert} className="text-sm leading-6 text-paper">
            {alert}
          </li>
        ))}
      </ul>
      <Link href="/watch" className="mt-2 inline-block text-sm font-semibold text-amber underline-offset-4 hover:underline">
        Open Watch
      </Link>
    </section>
  );
}
