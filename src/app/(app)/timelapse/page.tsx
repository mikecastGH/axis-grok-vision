import { connection } from "next/server";
import { Frame } from "@/components/ui";
import { readConfig } from "@/lib/config";
import { imageUrlFor } from "@/lib/media";
import { getStore } from "@/lib/store";
import { formatClock } from "@/lib/time";

const TIMELAPSE_GALLERY_LIMIT = 200;

export default async function TimelapsePage() {
  await connection();
  const store = await getStore();
  const frames = await store.listTimelapse(TIMELAPSE_GALLERY_LIMIT);
  const { timezone, retentionDays, timelapseRetentionDays } = readConfig();
  return (
    <div className="px-4">
      <h1 className="mb-3 mt-4 text-sm font-medium text-muted">Seasonal time-lapse</h1>
      <p className="text-xs leading-5 text-muted">
        One daylight frame per day, the one closest to midday. These daily frames are kept for {timelapseRetentionDays} days (about a season), even after other
        images are deleted at {retentionDays} days.
      </p>
      {frames.length === 0 ? (
        <p className="mt-4 text-sm leading-6 text-muted">No time-lapse frames yet. The first daylight midday frame will be kept.</p>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3">
          {frames.map((frame) => (
            <figure key={frame.localDate} className="overflow-hidden rounded-2xl border border-line bg-panel">
              <Frame compact src={imageUrlFor(frame.snapshotKey) ?? ""} alt={`Daylight frame from ${frame.localDate}`} />
              <figcaption className="px-3 py-2 text-xs text-muted">
                {frame.localDate} · {formatClock(frame.capturedAt, timezone)}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </div>
  );
}
