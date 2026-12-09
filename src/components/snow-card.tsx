import { SNOW_ROWS, SNOW_ROW_LABEL, type SnowLog } from "@/lib/snow";
import { formatWhen } from "@/lib/time";

const TONE_CLASS = {
  good: "bg-sage text-ink",
  mid: "bg-amber text-ink",
  bad: "bg-coral text-ink",
  plain: "bg-panel-2 text-paper",
} as const;

const COVER_LABEL = { none: "No snow", trace: "Trace of snow", partial: "Partial snow cover", full: "Full snow cover" } as const;
const ICE_LABEL = { none: "No ice seen", possible: "Ice possible", likely: "Ice likely" } as const;

function yesNo(value: boolean | null, yes: string, no: string): string {
  if (value === null) return "Can't tell";
  return value ? yes : no;
}

export function SnowCard({ snow, timeZone }: { snow: SnowLog; timeZone: string }) {
  const current = snow.current;
  return (
    <section aria-labelledby="snow-heading" className="mt-4 rounded-2xl border border-line bg-panel p-4">
      <p id="snow-heading" className="text-xs uppercase tracking-wide text-muted">
        Snow &amp; ice
      </p>
      {current ? (
        <>
          <p className="mt-2 font-serif text-xl leading-7">
            {COVER_LABEL[current.data.snow_cover.value]} · {ICE_LABEL[current.data.ice_risk.value]}
          </p>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm leading-6">
            <dt className="text-muted">Snow cover</dt>
            <dd className="text-paper">
              {COVER_LABEL[current.data.snow_cover.value]} ({current.data.snow_cover.confidence} confidence)
            </dd>
            <dt className="text-muted">Est. depth</dt>
            <dd className="text-paper">
              {current.data.est_snow_depth_in.value === null
                ? "Can't tell from this frame"
                : `About ${current.data.est_snow_depth_in.value} in (${current.data.est_snow_depth_in.confidence} confidence)`}
            </dd>
            <dt className="text-muted">Ice on steps</dt>
            <dd className="text-paper">
              {ICE_LABEL[current.data.ice_risk.value]}
              {current.data.ice_risk.why ? `: ${current.data.ice_risk.why}` : ""}
            </dd>
            <dt className="text-muted">Walkway cleared</dt>
            <dd className="text-paper">{yesNo(current.data.walkway_cleared.value, "Yes", "No")}</dd>
            <dt className="text-muted">Plow or shovel</dt>
            <dd className="text-paper">{yesNo(current.data.plow_or_shovel_seen, "Seen", "Not seen")}</dd>
            <dt className="text-muted">Shovel needed</dt>
            <dd className="text-paper">{current.data.shovel_needed ? "Yes" : "No"}</dd>
          </dl>
          <p className="mt-3 text-xs leading-5 text-muted">
            From the {formatWhen(current.observedAt, timeZone)} reading. Depth is estimated from daylight frames only; night and infrared
            frames can hide snow and ice, so treat this as a guide, not a measurement.
          </p>
        </>
      ) : (
        <p className="mt-2 text-sm leading-6 text-muted">
          No snow and ice reading yet. The next Daily Morning Yard Report will start the log.
        </p>
      )}
      {snow.readings > 0 ? (
        <div className="mt-4 border-t border-line pt-3">
          <p className="text-xs uppercase tracking-wide text-muted">Last 7 days · {snow.readings} readings</p>
          <div className="mt-2 grid grid-cols-[3.2rem_repeat(7,minmax(0,1fr))] items-center gap-1">
            <span />
            {snow.days.map((day) => (
              <span key={day.key} className="text-center text-[10px] text-muted">
                {day.label}
              </span>
            ))}
            {SNOW_ROWS.map((row) => (
              <Row key={row} row={row} snow={snow} />
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function Row({ row, snow }: { row: (typeof SNOW_ROWS)[number]; snow: SnowLog }) {
  return (
    <>
      <span className="text-[11px] text-muted">{SNOW_ROW_LABEL[row]}</span>
      {snow.days.map((day) => {
        const cell = day.cells[row];
        if (!cell) {
          return (
            <span key={day.key} className="rounded-md border border-line py-1 text-center text-[10px] text-muted">
              ·
            </span>
          );
        }
        return (
          <span key={day.key} title={`${day.label}: ${cell.title}`} className={`truncate rounded-md py-1 text-center text-[10px] font-semibold ${TONE_CLASS[cell.tone]}`}>
            {cell.label}
          </span>
        );
      })}
    </>
  );
}
