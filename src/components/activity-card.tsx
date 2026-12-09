import { ActivityRefresh } from "@/components/activity-refresh";
import { hourLabel, type ActivityState } from "@/lib/activity";
import { formatClock, formatWhen } from "@/lib/time";

const LABEL = { daily: "Today", pattern: "7-day pattern", unusual: "Anything unusual" } as const;

export function ActivityCard({ activity, timeZone }: { activity: ActivityState; timeZone: string }) {
  const { facts } = activity;
  const totals = facts.hours.map((h) => h.counts.person + h.counts.vehicle + h.counts.bike);
  const max = Math.max(1, ...totals);
  return (
    <section aria-labelledby="activity-heading" className="mt-4 rounded-2xl border border-line bg-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p id="activity-heading" className="text-xs uppercase tracking-wide text-muted">Activity · camera analytics</p>
        <span className={`rounded-full border px-2 text-xs ${activity.mode === "metadata_only" ? "border-amber text-amber" : "border-line text-muted"}`}>
          {activity.mode === "metadata_only" ? "Metadata only · no images" : "Normal mode"}
        </span>
      </div>
      <p className="mt-2 font-serif text-xl leading-7">
        {facts.total === 0
          ? "No tracks today yet"
          : `${facts.counts.person} ${facts.counts.person === 1 ? "person" : "people"} · ${facts.counts.vehicle} ${facts.counts.vehicle === 1 ? "vehicle" : "vehicles"} · ${facts.counts.bike} ${facts.counts.bike === 1 ? "bike" : "bikes"}`}
      </p>
      {facts.total > 0 ? (
        <div className="mt-3" aria-label="Objects per hour today">
          <div className="flex h-16 items-end gap-[2px]">
            {totals.map((count, hour) => (
              <div key={hour} title={`${hourLabel(hour)}: ${count}`} className={`flex-1 rounded-sm ${count ? "bg-amber" : "bg-panel-2"}`} style={{ height: `${Math.max(6, (count / max) * 100)}%` }} />
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[10px] text-muted">
            <span>12 AM</span>
            <span>6 AM</span>
            <span>12 PM</span>
            <span>6 PM</span>
            <span>11 PM</span>
          </div>
        </div>
      ) : null}
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm leading-6">
        <dt className="text-muted">Busiest hour</dt>
        <dd className="text-paper">{facts.busiest ? `${hourLabel(facts.busiest.hour)} (${facts.busiest.count})` : "—"}</dd>
        <dt className="text-muted">Longest stay</dt>
        <dd className="text-paper">{facts.longest ? `${facts.longest.text} · ${formatClock(facts.longest.at, timeZone)}` : "—"}</dd>
        <dt className="text-muted">7-day average</dt>
        <dd className="text-paper">{facts.weekAvg.days ? `${facts.weekAvg.person} people, ${facts.weekAvg.vehicle} vehicles, ${facts.weekAvg.bike} bikes a day` : "Not enough history yet"}</dd>
      </dl>
      <div className="mt-3 flex flex-col gap-2">
        {(["daily", "pattern", "unusual"] as const).map((kind) => (
          <div key={kind}>
            <p className="text-xs text-muted">
              {LABEL[kind]} · {activity.summaries[kind].source === "grok" ? "Grok (text only)" : "built-in"}
            </p>
            <p className="text-sm leading-6 text-paper">{activity.summaries[kind].text}</p>
          </div>
        ))}
        {activity.yesterday ? (
          <div>
            <p className="text-xs text-muted">Yesterday · {activity.yesterday.source === "grok" ? "Grok (text only)" : "built-in"}</p>
            <p className="text-sm leading-6 text-paper">{activity.yesterday.text}</p>
          </div>
        ) : null}
      </div>
      {activity.recent.length > 0 ? (
        <>
          <p className="mt-4 text-xs uppercase tracking-wide text-muted">Latest tracks</p>
          <ul className="mt-1 flex flex-col gap-1">
            {activity.recent.map((t) => (
              <li key={t.id} className="text-sm leading-6 text-paper">
                {formatWhen(t.at, timeZone)} · {t.text}
                {t.ruleHits.length ? <span className="ml-2 rounded-full border border-amber px-2 text-xs text-amber">rule</span> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {activity.rejects && activity.rejects.count > 0 ? (
        <p className="mt-3 text-xs leading-5 text-amber">
          {activity.rejects.count} unfiltered camera message{activity.rejects.count === 1 ? "" : "s"} rejected (last {formatWhen(activity.rejects.last, timeZone)}): they carried an image, plate or face field. Check the on-camera filter.
        </p>
      ) : null}
      {facts.total > 0 ? <ActivityRefresh /> : null}
      <p className="mt-3 text-xs leading-5 text-muted">
        From the camera&apos;s own object tracks (class, colors, direction, time in view). No images, plates or faces are accepted, and nobody is identified.
        {activity.lastTrackAt ? ` Last track ${formatWhen(activity.lastTrackAt, timeZone)}.` : " No tracks received yet."}
      </p>
    </section>
  );
}
