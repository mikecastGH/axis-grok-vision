import { ROW_LABEL, TREND_ROWS, humanize, shortLabel, toneOf } from "@/lib/scene";
import type { Trend } from "@/lib/scene";

const TONE_CLASS = {
  good: "bg-sage text-ink",
  mid: "bg-amber text-ink",
  bad: "bg-coral text-ink",
  sky: "bg-sky text-ink",
  plain: "bg-panel-2 text-paper",
} as const;

export function YardTrend({ trend }: { trend: Trend }) {
  if (trend.total === 0) {
    return <p className="mt-4 text-xs leading-5 text-muted">The 7-day trend fills in as readings come in, about one an hour in daylight.</p>;
  }
  return (
    <div className="mt-4 border-t border-line pt-3">
      <p className="text-xs uppercase tracking-wide text-muted">Last 7 days · {trend.total} readings</p>
      <div className="mt-2 grid grid-cols-[3.2rem_repeat(7,minmax(0,1fr))] items-center gap-1">
        <span />
        {trend.days.map((day) => (
          <span key={day.key} className="text-center text-[10px] text-muted">
            {day.label}
          </span>
        ))}
        {TREND_ROWS.map((row) => (
          <Row key={row} row={row} trend={trend} />
        ))}
      </div>
      {trend.changes.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-1">
          {trend.changes.map((change) => (
            <li key={change} className="text-sm leading-6 text-paper">
              {change}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Row({ row, trend }: { row: (typeof TREND_ROWS)[number]; trend: Trend }) {
  return (
    <>
      <span className="text-[11px] text-muted">{ROW_LABEL[row]}</span>
      {trend.days.map((day) => {
        const cell = day.cells[row];
        if (!cell) return <span key={day.key} className="rounded-md border border-line py-1 text-center text-[10px] text-muted">·</span>;
        return (
          <span
            key={day.key}
            title={`${day.label}: ${humanize(cell.value)} (${cell.confidence} confidence, ${cell.count} readings)`}
            className={`truncate rounded-md py-1 text-center text-[10px] font-semibold ${TONE_CLASS[toneOf(cell.value)]} ${cell.confidence === "medium" ? "opacity-80" : ""}`}
          >
            {shortLabel(cell.value)}
          </span>
        );
      })}
    </>
  );
}
