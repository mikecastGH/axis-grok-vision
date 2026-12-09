import { authorize, ownerOnly } from "@/lib/guard";
import { json } from "@/lib/http";
import { deleteMedia } from "@/lib/media";
import { getStore } from "@/lib/store";

export async function POST(request: Request) {
  const access = await authorize(request);
  const denied = ownerOnly(access);
  if (denied) return denied;
  const store = await getStore();
  const removed = await store.deleteByScenario("test");
  for (const event of removed) {
    await deleteMedia(event.snapshotKey);
  }
  return json({ ok: true, removed: removed.length });
}
