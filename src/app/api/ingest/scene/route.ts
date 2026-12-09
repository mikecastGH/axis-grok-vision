import { secretMatches } from "@/lib/auth";
import { readConfig } from "@/lib/config";
import { json } from "@/lib/http";
import { METADATA_OFF, metadataEnabled, noteRejected } from "@/lib/metadata-mode";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getStore } from "@/lib/store";
import { MAX_SCENE_BODY, parseSceneBody, saveSceneTrack } from "@/lib/tracks";

export const maxDuration = 20;

/**
 * Camera analytics metadata from the EMQX rule on axis/+/scene/#. One consolidated object track per call.
 * Authenticated exactly like /api/ingest/mqtt (INGEST_SECRET via x-ingest-secret or HTTP Basic).
 * Text only: messages carrying an image, plate or face field are rejected and nothing is stored.
 */
export async function POST(request: Request) {
  if (!metadataEnabled()) return json(METADATA_OFF, 404);
  if (!process.env.INGEST_SECRET) {
    return json({ error: "INGEST_SECRET is not configured." }, 503);
  }
  if (!secretMatches(request, process.env.INGEST_SECRET)) {
    return json({ error: "Unauthorized." }, 401);
  }
  if (!rateLimit(`scene:${clientIp(request)}`, 120, 60_000)) {
    return json({ error: "Slow down." }, 429);
  }
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  if (type && !type.includes("application/json")) return json({ error: "Send JSON only. Images are not accepted." }, 415);
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_SCENE_BODY) return json({ error: "Payload is too large. Use the on-camera filter (metadata-transform.jq)." }, 413);
  const text = await request.text();
  if (text.length > MAX_SCENE_BODY) return json({ error: "Payload is too large. Use the on-camera filter (metadata-transform.jq)." }, 413);
  let raw: unknown = null;
  try {
    raw = JSON.parse(text);
  } catch {
    return json({ error: "Expected a JSON object track." }, 400);
  }
  const parsed = parseSceneBody(raw, { fallbackDeviceId: readConfig().deviceId });
  const store = await getStore();
  if (!parsed.ok) {
    if (parsed.status === 200) return json({ ok: true, stored: false, ignored: parsed.ignored });
    if (parsed.rejected) await noteRejected(store, parsed.error).catch(() => undefined);
    return json({ error: parsed.error }, 400);
  }
  const saved = await saveSceneTrack(store, parsed);
  return json({ ok: true, stored: saved.status === "created", duplicate: saved.status === "duplicate", id: saved.id, ruleHits: saved.ruleHits, snap: saved.snap });
}
