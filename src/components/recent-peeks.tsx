import { formatWhen } from "@/lib/time";
import type { PeekRequest } from "@/lib/types";

export function RecentPeeks({ peeks, timeZone }: { peeks: PeekRequest[]; timeZone: string }) {
  if (peeks.length === 0) return null;
  return (
    <section aria-labelledby="recent-peeks-heading" className="mt-3 rounded-2xl border border-line bg-panel p-3">
      <p id="recent-peeks-heading" className="text-xs uppercase tracking-wide text-muted">
        Recent peeks · text only
      </p>
      <ul className="mt-2 flex flex-col gap-2">
        {peeks.map((peek) => (
          <li key={peek.id} className="border-t border-line pt-2 first:border-t-0 first:pt-0">
            <p className="text-xs text-muted">
              {formatWhen(peek.requestedAt, timeZone)}
              {peek.question ? ` · “${peek.question}”` : ""}
            </p>
            <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-sm leading-5 text-paper">{peek.answer ?? peek.detail ?? "No answer."}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
