import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { DayHeading, DemoNote, EventCard } from "@/components/ui";
import { getStore } from "@/lib/store";
import { localDateString } from "@/lib/time";
import { matchesFilter, toEventView, type EventView } from "@/lib/view";

function groupByDay(views: EventView[], timeZone: string) {
  const groups: { day: string; iso: string; events: EventView[] }[] = [];
  for (const event of views) {
    const day = localDateString(new Date(event.occurredAt), timeZone);
    const last = groups.at(-1);
    if (!last || last.day !== day) groups.push({ day, iso: event.occurredAt, events: [event] });
    else last.events.push(event);
  }
  return groups;
}

const FILTERS = [
  ["", "All"],
  ["people", "People"],
  ["vehicles", "Vehicles"],
  ["animals", "Animals"],
  ["deliveries", "Deliveries"],
  ["sounds", "Sounds"],
  ["quiet", "Quiet"],
] as const;

export default function Page({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  return (
    <Suspense fallback={<p className="px-4 py-8 text-sm text-muted">Loading the log…</p>}>
      <Events searchParams={searchParams} />
    </Suspense>
  );
}

async function Events({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  await connection();
  const { filter } = await searchParams;
  const store = await getStore();
  const [settings, events, meta] = await Promise.all([store.getSettings(), store.listEvents({ limit: 200 }), store.getMeta()]);
  const views = events.map(toEventView).filter((event) => matchesFilter(event, filter));
  const groups = groupByDay(views, settings.timezone);
  const liveCount = events.filter((event) => !event.id.startsWith("demo_")).length;

  return (
    <div className="px-4">
      <DemoNote demo={meta.demo} liveCount={liveCount} />
      <h1 className="mt-4 font-serif text-4xl">Log</h1>
      <div className="mt-4 flex gap-2 overflow-x-auto pb-2">
        {FILTERS.map(([value, label]) => {
          const current = (filter ?? "") === value;
          const href = value ? `/events?filter=${value}` : "/events";
          return (
            <Link
              key={label}
              href={href}
              aria-current={current ? "page" : undefined}
              className={`h-10 shrink-0 rounded-full px-4 text-sm leading-10 ${current ? "bg-amber text-ink" : "border border-line text-paper"}`}
            >
              {label}
            </Link>
          );
        })}
      </div>
      {views.length === 0 ? <p className="mt-6 text-sm text-muted">Nothing in this filter yet.</p> : null}
      <div className="mt-2 flex flex-col gap-3">
        {groups.map((group) => (
          <section key={group.day}>
            <DayHeading iso={group.iso} timeZone={settings.timezone} />
            <div className="mt-2 flex flex-col gap-3">
              {group.events.map((event) => (
                <EventCard key={event.id} event={event} timeZone={settings.timezone} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
