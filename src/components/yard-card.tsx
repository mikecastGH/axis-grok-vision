import { YardTrend } from "@/components/yard-trend";
import { YardRefresh } from "@/components/yard-refresh";
import { ConfidenceChip } from "@/components/ui";
import { ZDR_NEEDS_CREDIT_MESSAGE } from "@/lib/ai";
import { formatWhen } from "@/lib/time";
import type { YardState } from "@/lib/yard";

export function YardCard({ state, timeZone }: { state: YardState; timeZone: string }) {
  const { report } = state;
  return (
    <section aria-labelledby="yard-heading" className="mt-4 rounded-2xl border border-line bg-panel p-4">
      <p id="yard-heading" className="text-xs uppercase tracking-wide text-muted">
        Daily Morning Yard Report
      </p>
      {report ? (
        <>
          <p className="mt-2 font-serif text-xl leading-7">{report.summary}</p>
          {report.todos.length > 0 ? (
            <ul className="mt-3 flex flex-col gap-2">
              {report.todos.map((todo, index) => (
                <li key={index} className="flex items-start gap-2 text-sm leading-6">
                  <ConfidenceChip level={todo.confidence} />
                  <span className="text-paper">{todo.text}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm leading-6 text-muted">Nothing needs doing that I can see.</p>
          )}
          <p className="mt-3 text-xs text-muted">
            Generated {formatWhen(report.at, timeZone)} from the {formatWhen(report.frameAt, timeZone)} frame. Made once each morning; tap refresh for a new one. I only go by what is visible.
          </p>
        </>
      ) : (
        <p className="mt-2 text-sm leading-6 text-muted">
          {!state.aiEnabled
            ? "AI is switched off, so there is no yard report."
            : state.hasDaylightFrame
              ? "No report yet. Tap refresh to look at the latest daylight frame."
              : "No daylight frame yet. Reports use the periodic and snap frames taken in daylight."}
        </p>
      )}
      {!report && state.lastFailureReason === "zdr_requires_credit" ? (
        <p className="mt-2 text-sm leading-6 text-amber">{ZDR_NEEDS_CREDIT_MESSAGE}</p>
      ) : null}
      {state.aiEnabled ? <YardRefresh label={report ? "Refresh report" : "Make a report"} /> : null}
      <YardTrend trend={state.trend} />
    </section>
  );
}
