import { authorize, ownerOnly } from "@/lib/guard";
import { json } from "@/lib/http";
import { deleteMedia } from "@/lib/media";
import { getStore } from "@/lib/store";
import { readConfig } from "@/lib/config";
import { purgeTestTracks } from "@/lib/tracks";
import { clearRejects } from "@/lib/metadata-mode";

export async function POST(request: Request) {
  const access = await authorize(request);
  const denied = ownerOnly(access);
  if (denied) return denied;
  const store = await getStore();
  const removed = await store.deleteByScenario("test");
  for (const event of removed) {
    await deleteMedia(event.snapshotKey);
  }
  const tracks = await purgeTestTracks(store, readConfig().deviceId);
  await clearRejects(store).catch(() => undefined);
  return json({ ok: true, removed: removed.length, tracks });
}
