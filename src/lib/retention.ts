import { readConfig } from "@/lib/config";
import { deleteMedia } from "@/lib/media";
import { SCENE_HOURLY_KEEP_DAYS, SCENE_TRACK_KEEP_DAYS } from "@/lib/tracks";
import type { Store } from "@/lib/types";

export const SCENE_KEEP_DAYS = 90;

export async function retain(store: Store, now = new Date()): Promise<{ events: number; stories: number; timelapse: number }> {
  const days = readConfig().retentionDays;
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  const removed = await store.deleteOlderThan(cutoff);
  for (const event of removed.events) {
    await deleteMedia(event.snapshotKey);
  }
  // Scene readings are small text rows with no images, so they are kept much longer than frames.
  await store.deleteScenesOlderThan(new Date(now.getTime() - SCENE_KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString());
  // The one-per-day time-lapse frames are exempt from the regular image retention and use their own,
  // longer window (TIMELAPSE_RETENTION_DAYS, default 180). Blob expiry for the timelapse/ prefix is
  // set to the same number of days when the frame is written.
  const timelapseDays = readConfig().timelapseRetentionDays;
  const timelapseCutoffDate = new Date(now.getTime() - timelapseDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const oldFrames = await store.deleteTimelapseOlderThan(timelapseCutoffDate);
  for (const frame of oldFrames) {
    await deleteMedia(frame.snapshotKey, { caller: "timelapse" });
  }
  // Camera analytics metadata (text only): tracks for 30 days, hourly counts for 400 days.
  await store.deleteSceneTracksOlderThan(new Date(now.getTime() - SCENE_TRACK_KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString());
  await store.deleteSceneHourlyOlderThan(new Date(now.getTime() - SCENE_HOURLY_KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString());
  return { events: removed.events.length, stories: removed.stories, timelapse: oldFrames.length };
}
