"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge, Frame, badgeFor } from "@/components/ui";
import { formatClock, formatDay, localDateString } from "@/lib/time";
import type { EventView } from "@/lib/view";

export function Timeline({
  events,
  timeZone,
  view,
  initialCount = 5,
}: {
  events: EventView[];
  timeZone: string;
  view: "all" | "activity";
  initialCount?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const hiddenCount = Math.max(0, events.length - initialCount);
  const shown = expanded ? events : events.slice(0, initialCount);
  const groups: { key: string; iso: string; items: EventView[] }[] = [];
  for (const event of shown) {
    const key = localDateString(new Date(event.occurredAt), timeZone);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(event);
    else groups.push({ key, iso: event.occurredAt, items: [event] });
  }
  const toggleClass =
    "mt-3 h-10 w-full rounded-full border border-line text-sm text-paper hover:border-amber";
  return (
    <section aria-labelledby="timeline-heading" className="mt-2">
      <div className="flex items-center justify-between">
        <h2 id="timeline-heading" className="text-sm font-medium text-muted">
          What I have seen
        </h2>
        <nav className="flex gap-3 text-xs">
          <Link href="/" className={view === "all" ? "font-semibold text-amber" : "text-muted"}>
            Everything
          </Link>
          <Link href="/?view=activity" className={view === "activity" ? "font-semibold text-amber" : "text-muted"}>
            Activity only
          </Link>
        </nav>
      </div>
      {groups.length === 0 ? (
        <p className="mt-3 rounded-2xl border border-line bg-panel p-4 text-sm leading-6 text-muted">
          {view === "activity" ? "Nothing but quiet frames so far." : "No described frames yet."}
        </p>
      ) : null}
      <div id="timeline-list">
        {groups.map((group) => (
          <div key={group.key}>
            <p className="px-1 pt-3 text-xs font-medium uppercase tracking-wide text-muted">{formatDay(group.iso, timeZone)}</p>
            <ol className="mt-1 flex flex-col gap-2">
              {group.items.map((event) => {
                const kind = badgeFor(event);
                return (
                  <li key={event.id} className="flex gap-3 rounded-2xl border border-line bg-panel p-3">
                    {event.imageUrl ? (
                      <div className="w-20 shrink-0 overflow-hidden rounded-xl">
                        <Frame compact src={event.imageUrl} alt="" />
                      </div>
                    ) : null}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-paper">{formatClock(event.occurredAt, timeZone)}</span>
                        <Badge kind={kind} label={kind === "audio" ? "sound" : kind} />
                      </div>
                      <p className="mt-1 text-sm leading-5 text-paper">{event.caption ?? event.tags ?? "No description yet."}</p>
                      {event.caption && event.tags ? <p className="mt-1 text-xs leading-5 text-muted">Camera tags: {event.tags}</p> : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </div>
      {hiddenCount > 0 ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="timeline-list"
          onClick={() => setExpanded((value) => !value)}
          className={toggleClass}
        >
          {expanded ? "Show fewer" : `Show more (${hiddenCount} older)`}
        </button>
      ) : null}
    </section>
  );
}
