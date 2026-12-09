import { getActivityState } from "@/lib/activity";
import { authorize, ownerOnly } from "@/lib/guard";
import { json } from "@/lib/http";
import { METADATA_OFF, metadataEnabled } from "@/lib/metadata-mode";
import { getStore } from "@/lib/store";

/** Owner only. Counts, trends and recent tracks from the camera's analytics metadata (text only). */
export async function GET(request: Request) {
  const denied = ownerOnly(await authorize(request));
  if (denied) return denied;
  if (!metadataEnabled()) return json(METADATA_OFF, 404);
  return json(await getActivityState(await getStore()));
}
