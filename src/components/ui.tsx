import { formatDay, formatWhen } from "@/lib/time";
import type { EventView } from "@/lib/view";

const BADGE: Record<string, string> = {
  person: "bg-amber text-ink",
  vehicle: "bg-sky text-ink",
  animal: "bg-sage text-ink",
  delivery: "bg-paper text-ink",
  audio: "bg-coral text-ink",
  periodic: "bg-panel-2 text-muted",
  quiet: "border border-line text-muted",
};

export function Badge({ kind, label }: { kind: string; label?: string }) {
  return (
    <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${BADGE[kind] ?? BADGE.quiet}`}>
      {label ?? kind}
    </span>
  );
}

export function badgeFor(event: EventView): string {
  if (event.source === "audio") return "audio";
  if (event.kind === "periodic") return "periodic";
  if (event.aiClass && event.aiClass !== "nothing") return event.aiClass;
  return "quiet";
}

export function alertLabel(status: string): string {
  switch (status) {
    case "sent":
      return "Alerted";
    case "queued":
      return "Queued";
    case "debounced":
      return "Held";
    case "failed":
      return "Email failed";
    case "pending":
      return "Pending";
    default:
      return "Quiet";
  }
}

export function Frame({ src, alt, priority = false, compact = false }: { src: string; alt: string; priority?: boolean; compact?: boolean }) {
  return (
    <div className={compact ? "viewfinder viewfinder-compact" : "viewfinder"}>
      {/* Camera frames are dynamic bytes or demo drawings, not next/image assets. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={alt} fetchPriority={priority ? "high" : "auto"} />
    </div>
  );
}

export function EventCard({ event, timeZone }: { event: EventView; timeZone: string }) {
  const kind = badgeFor(event);
  return (
    <article className="flex gap-3 rounded-2xl border border-line bg-panel p-3">
      {event.imageUrl ? (
        <div className="w-24 shrink-0 overflow-hidden rounded-xl">
          <Frame compact src={event.imageUrl} alt="" />
        </div>
      ) : (
        <div className="flex h-16 w-24 shrink-0 items-center justify-center rounded-xl bg-panel-2 text-xs text-muted">No frame</div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge kind={kind} label={kind === "audio" ? "sound" : kind} />
          <span className="text-xs text-muted">{alertLabel(event.alertStatus)}</span>
        </div>
        <p className="mt-1 text-sm leading-5 text-paper">{event.caption ?? "No description yet."}</p>
        <p className="mt-1 text-xs text-muted">{formatWhen(event.occurredAt, timeZone)}</p>
      </div>
    </article>
  );
}

export function DayHeading({ iso, timeZone }: { iso: string; timeZone: string }) {
  return <h2 className="px-1 pt-4 text-sm font-medium text-muted">{formatDay(iso, timeZone)}</h2>;
}

export function DemoNote({ demo, liveCount }: { demo: boolean; liveCount: number }) {
  if (!demo && liveCount === 0) {
    return (
      <p className="mx-4 mt-3 rounded-2xl border border-line bg-panel px-3 py-3 text-sm leading-6 text-muted">
        Waiting for the camera. The click-by-click setup is in SETUP.md. Until then, turn on demo mode to see a sample night.
      </p>
    );
  }
  if (!demo) return null;
  return (
    <p className="mx-4 mt-3 rounded-2xl border border-amber/40 bg-amber/10 px-3 py-2 text-sm leading-6 text-amber">
      {liveCount > 0
        ? "Sample night is mixed with live events. Remove the samples in Settings when you are done looking."
        : "Sample night. The camera is not connected yet."}
    </p>
  );
}

const CONFIDENCE: Record<string, string> = {
  high: "bg-sage text-ink",
  medium: "bg-amber text-ink",
  low: "border border-line text-muted",
};

export function ConfidenceChip({ level }: { level: string }) {
  return (
    <span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${CONFIDENCE[level] ?? CONFIDENCE.low}`}>
      {level}
    </span>
  );
}
