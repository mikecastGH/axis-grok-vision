import { connection } from "next/server";
import Link from "next/link";
import { readConfig } from "@/lib/config";
import { getStore } from "@/lib/store";
import { formatWhen } from "@/lib/time";
import { getWatchState } from "@/lib/watch";
import { ActivityCard } from "@/components/activity-card";
import { getActivityState } from "@/lib/activity";
import { metadataEnabled } from "@/lib/metadata-mode";

export default async function WatchPage() {
  await connection();
  const store = await getStore();
  const [watch, settings, peeks, activity] = await Promise.all([
    getWatchState(store),
    store.getSettings(),
    store.listPeeks(readConfig().deviceId, 8),
    metadataEnabled() ? getActivityState(store) : Promise.resolve(null),
  ]);
  const tz = settings.timezone;
  const tri = (value: boolean | null, yes: string, no: string) => (value === null ? "Can't tell" : value ? yes : no);

  return (
    <div className="px-4">
      <h1 className="mb-3 mt-4 text-sm font-medium text-muted">Watch</h1>
      <p className="text-xs leading-5 text-muted">
        Built from the structured details Grok returns with each frame description. Only what the frames show; &quot;Can&apos;t tell&quot; means it was not visible.
        {watch.readings === 0 ? " No detailed readings yet; they start with the next described frame." : ` ${watch.readings} readings in the last 7 days.`}
      </p>

      {activity ? <ActivityCard activity={activity} timeZone={tz} /> : null}

      <section aria-labelledby="package-heading" className="mt-4 rounded-2xl border border-line bg-panel p-4">
        <p id="package-heading" className="text-xs uppercase tracking-wide text-muted">Package watch</p>
        <p className="mt-2 font-serif text-xl leading-7">
          {watch.package.present === null ? "No confident package reading yet" : watch.package.present ? "A package looks present" : "No package seen"}
          {watch.package.location && watch.package.present ? ` · ${watch.package.location}` : ""}
        </p>
        {watch.package.changes.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-1">
            {watch.package.changes.map((change) => (
              <li key={`${change.eventId}-${change.kind}`} className="text-sm leading-6 text-paper">
                {change.kind === "appeared" ? "Package appeared" : "Package gone"} · {formatWhen(change.at, tz)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm leading-6 text-muted">No package arrivals or pickups logged yet.</p>
        )}
      </section>

      <section aria-labelledby="checks-heading" className="mt-4 rounded-2xl border border-line bg-panel p-4">
        <p id="checks-heading" className="text-xs uppercase tracking-wide text-muted">Leave-it-on checks · last 12 hours</p>
        <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-sm leading-6">
          {watch.checks.map((check) => (
            <div key={check.key} className="contents">
              <dt className="text-paper">{check.label}</dt>
              <dd className={check.value ? "font-semibold text-amber" : "text-muted"}>
                {tri(check.value, "Yes", "No")}
                {check.at ? <span className="ml-1 text-xs text-muted"> · {formatWhen(check.at, tz)}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="health-heading" className="mt-4 rounded-2xl border border-line bg-panel p-4">
        <p id="health-heading" className="text-xs uppercase tracking-wide text-muted">Camera health</p>
        <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-sm leading-6">
          {watch.health.items.map((item) => (
            <div key={item.key} className="contents">
              <dt className="text-paper">{item.label}</dt>
              <dd className={item.value ? "font-semibold text-amber" : "text-muted"}>{tri(item.value, "Seen", "Not seen")}</dd>
            </div>
          ))}
          <dt className="text-paper">Framing vs reference view</dt>
          <dd className={watch.health.framing.value === "changed" ? "font-semibold text-amber" : "text-muted"}>
            {watch.health.framing.value === "changed" ? "Looks changed" : watch.health.framing.value === "same" ? "Same" : "Unknown"}
          </dd>
        </dl>
        {watch.health.note ? <p className="mt-2 text-sm leading-6 text-muted">{watch.health.note}</p> : null}
      </section>

      <section aria-labelledby="wildlife-heading" className="mt-4 rounded-2xl border border-line bg-panel p-4">
        <p id="wildlife-heading" className="text-xs uppercase tracking-wide text-muted">Wildlife diary · last 7 days</p>
        {watch.wildlife.weekly.length > 0 ? (
          <p className="mt-2 font-serif text-xl leading-7">
            {watch.wildlife.weekly.map((item) => `${item.species} ×${item.count}`).join(", ")}
          </p>
        ) : (
          <p className="mt-2 text-sm leading-6 text-muted">No animals logged in the last 7 days.</p>
        )}
        {watch.wildlife.entries.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-1">
            {watch.wildlife.entries.slice(0, 12).map((entry, index) => (
              <li key={`${entry.eventId}-${index}`} className="text-sm leading-6 text-paper">
                {entry.species} ({entry.confidence} confidence) · {formatWhen(entry.at, tz)}
              </li>
            ))}
          </ul>
        ) : null}
        <p className="mt-2 text-xs text-muted">Species are Grok&apos;s best guess from one frame.</p>
      </section>

      <section aria-labelledby="changed-heading" className="mt-4 rounded-2xl border border-line bg-panel p-4">
        <p id="changed-heading" className="text-xs uppercase tracking-wide text-muted">What changed since yesterday</p>
        {watch.changed.status === "ok" ? (
          watch.changed.changes.length > 0 ? (
            <ul className="mt-2 flex flex-col gap-1">
              {watch.changed.changes.map((change) => (
                <li key={change} className="text-sm leading-6 text-paper">{change}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm leading-6 text-muted">Nothing notable changed between the two morning readings.</p>
          )
        ) : (
          <p className="mt-2 text-sm leading-6 text-muted">
            {watch.changed.status === "no_today" ? "No morning reading yet today." : "No earlier day's reading to compare with yet."}
          </p>
        )}
        {watch.changed.todayAt && watch.changed.previousAt ? (
          <p className="mt-2 text-xs text-muted">
            Compared {formatWhen(watch.changed.todayAt, tz)} with {formatWhen(watch.changed.previousAt, tz)}.
          </p>
        ) : null}
      </section>

      <section aria-labelledby="peeks-heading" className="mt-4 rounded-2xl border border-line bg-panel p-4">
        <p id="peeks-heading" className="text-xs uppercase tracking-wide text-muted">Recent peeks · text only</p>
        {peeks.length > 0 ? (
          <ul className="mt-2 flex flex-col gap-3">
            {peeks.map((peek) => (
              <li key={peek.id} className="border-t border-line pt-2 first:border-t-0 first:pt-0">
                <p className="text-xs text-muted">
                  {formatWhen(peek.requestedAt, tz)} · {peek.status}
                  {peek.question ? ` · “${peek.question}”` : ""}
                </p>
                <p className="mt-1 whitespace-pre-line text-sm leading-6 text-paper">{peek.answer ?? peek.detail ?? "No answer."}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm leading-6 text-muted">No peeks yet.</p>
        )}
      </section>

      <Link href="/timelapse" className="mt-4 block rounded-2xl border border-line bg-panel p-4">
        <p className="text-xs uppercase tracking-wide text-muted">Seasonal time-lapse</p>
        <p className="mt-1 font-serif text-xl">{watch.timelapseCount} daily {watch.timelapseCount === 1 ? "frame" : "frames"}</p>
        <p className="mt-1 text-sm leading-6 text-muted">One daylight frame per day, closest to midday. Kept for {readConfig().timelapseRetentionDays} days (about a season); other images are deleted at {readConfig().retentionDays} days.</p>
      </Link>
    </div>
  );
}
