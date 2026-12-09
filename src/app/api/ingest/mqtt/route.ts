import { scheduleAfter } from "@/lib/after";
import { secretMatches } from "@/lib/auth";
import { readConfig } from "@/lib/config";
import { json } from "@/lib/http";
import { eventTimeAccepted, parseMqttBody } from "@/lib/parse";
import { captionAndFinalize, finalizeAlert, ingestMqtt } from "@/lib/pipeline";
import { isAudioSightEvent, requestSightForAudio } from "@/lib/sight";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getStore } from "@/lib/store";
import { metadataOnly } from "@/lib/metadata-mode";
import { sleep } from "@/lib/time";

export const maxDuration = 20;

export async function POST(request: Request) {
  if (!process.env.INGEST_SECRET) {
    return json({ error: "INGEST_SECRET is not configured." }, 503);
  }
  if (!secretMatches(request, process.env.INGEST_SECRET)) {
    return json({ error: "Unauthorized." }, 401);
  }
  if (!rateLimit(`mqtt:${clientIp(request)}`, 60, 60_000)) {
    return json({ error: "Slow down." }, 429);
  }
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 65_536) return json({ error: "Payload is too large." }, 413);
  const raw = await request.json().catch(() => null);
  if (!raw || typeof raw !== "object") return json({ error: "Expected a JSON event." }, 400);
  const parsed = parseMqttBody(raw, { fallbackDeviceId: readConfig().deviceId, receivedAt: new Date() });
  if (!eventTimeAccepted(parsed.occurredAt)) {
    return json({ error: "Event time is outside the 5 minute window." }, 400);
  }
  const store = await getStore();
  const saved = await ingestMqtt(store, raw);
  if (!saved.duplicate) {
    await scheduleAfter(async () => {
      const event = await store.getEvent(saved.id);
      if (event && isAudioSightEvent(event) && !(await metadataOnly(store))) await requestSightForAudio(store, event.id).catch(() => undefined);
      const grace = readConfig().alertGraceMs;
      if (grace > 0) await sleep(grace);
      const current = await store.getEvent(saved.id);
      if (current?.snapshotKey) await captionAndFinalize(store, saved.id);
      else await finalizeAlert(store, saved.id);
    });
  }
  return json({ ok: true, id: saved.id, duplicate: saved.duplicate });
}
