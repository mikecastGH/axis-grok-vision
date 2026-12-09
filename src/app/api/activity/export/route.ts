import { toAgvCounts, toAgvTrack, AGV_COUNTS_V1, AGV_TRACK_V1 } from "@/lib/agv-schema";
import { readConfig } from "@/lib/config";
import { authorize, ownerOnly } from "@/lib/guard";
import { json } from "@/lib/http";
import { METADATA_OFF, getZones, metadataEnabled } from "@/lib/metadata-mode";
import { getStore } from "@/lib/store";

/**
 * Owner only. The stored scene data in the camera-agnostic schemas:
 *   GET /api/activity/export?schema=track&hours=24   -> agv.track.v1 items
 *   GET /api/activity/export?schema=counts&hours=24  -> agv.counts.v1 items (hourly buckets)
 * Text only. Built for a future live scene model or any other consumer; nothing here is an image.
 */
export async function GET(request: Request) {
  const denied = ownerOnly(await authorize(request));
  if (denied) return denied;
  if (!metadataEnabled()) return json(METADATA_OFF, 404);
  const url = new URL(request.url);
  const schema = url.searchParams.get("schema") === "counts" ? "counts" : "track";
  const hours = Math.min(24 * 30, Math.max(1, Number(url.searchParams.get("hours")) || 24));
  const since = new Date(Date.now() - hours * 3_600_000).toISOString();
  const store = await getStore();
  const deviceId = readConfig().deviceId;
  if (schema === "counts") {
    return json({ schema: AGV_COUNTS_V1, items: toAgvCounts(await store.listSceneHourly(deviceId, since)) });
  }
  const [tracks, zones] = await Promise.all([store.listSceneTracks(deviceId, since), getZones(store)]);
  return json({ schema: AGV_TRACK_V1, items: tracks.slice(-500).map((track) => toAgvTrack(track, zones)) });
}
