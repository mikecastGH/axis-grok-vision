import { scheduleAfter } from "@/lib/after";
import { secretMatches } from "@/lib/auth";
import { readConfig } from "@/lib/config";
import { json } from "@/lib/http";
import { extractJpeg } from "@/lib/parse";
import { captionAndFinalize, ingestSnapshot } from "@/lib/pipeline";
import { autoYardReport } from "@/lib/yard";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getStore } from "@/lib/store";
import { getRuleSnap, metadataOnly, setRuleSnap } from "@/lib/metadata-mode";
import type { EventKind } from "@/lib/types";

export const maxDuration = 60;

const MAX_BYTES = 4_500_000;

export async function POST(request: Request) {
  if (!process.env.SNAPSHOT_SECRET) {
    return json({ error: "SNAPSHOT_SECRET is not configured." }, 503);
  }
  if (!secretMatches(request, process.env.SNAPSHOT_SECRET)) {
    return json({ error: "Unauthorized." }, 401);
  }
  if (!rateLimit(`snap-upload:${clientIp(request)}`, 30, 60_000)) {
    return json({ error: "Slow down." }, 429);
  }
  const url0 = new URL(request.url);
  const store0 = await getStore();
  let ruleSnap: Awaited<ReturnType<typeof getRuleSnap>> = null;
  if (await metadataOnly(store0)) {
    // Metadata-only mode: drop the image unread and unstored, unless it answers an opted-in rule snapshot.
    const pending = await getRuleSnap(store0);
    const allowed = parseKind(url0.searchParams.get("kind")) === "snap" && pending && Date.parse(pending.until) > Date.now();
    if (!allowed) return json({ ok: true, stored: false, dropped: "metadata_only" });
    ruleSnap = pending;
  }
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) return json({ error: "Image is too large." }, 413);
  const bytes = Buffer.from(await request.arrayBuffer());
  if (bytes.length > MAX_BYTES) return json({ error: "Image is too large." }, 413);
  const jpeg = extractJpeg(bytes);
  if (!jpeg) return json({ error: "Expected a JPEG image." }, 415);

  const url = new URL(request.url);
  const kind = parseKind(url.searchParams.get("kind"));
  const deviceId = url.searchParams.get("device") || readConfig().deviceId;
  const store = await getStore();
  const saved = await ingestSnapshot(store, { bytes: jpeg, contentType: "image/jpeg", kind, deviceId });
  if (saved.peek) return json({ ok: true, id: saved.id, kind, peek: true });
  if (ruleSnap) {
    // One rule snapshot in metadata-only mode: keep the frame with the camera's own track text, no vision call.
    await setRuleSnap(store, null);
    await store.updateEvent(saved.id, { caption: `Rule "${ruleSnap.ruleName}": ${ruleSnap.text}`, captionSource: "mock", captionStatus: "ready", scenario: `rule:${ruleSnap.ruleId}` });
    return json({ ok: true, id: saved.id, kind, rule: ruleSnap.ruleId });
  }
  await scheduleAfter(async () => {
    await captionAndFinalize(store, saved.id);
    if (kind === "periodic" || kind === "snap") await autoYardReport(store, saved.id);
  });
  return json({ ok: true, id: saved.id, kind });
}

function parseKind(value: string | null): EventKind {
  if (value === "periodic" || value === "snap" || value === "event") return value;
  return "event";
}
