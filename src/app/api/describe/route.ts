import { ZDR_NEEDS_CREDIT_MESSAGE } from "@/lib/ai";
import { aiConfigured } from "@/lib/config";
import { authorize, ownerOnly } from "@/lib/guard";
import { json } from "@/lib/http";
import { redescribe } from "@/lib/pipeline";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { getStore } from "@/lib/store";
import { metadataOnly } from "@/lib/metadata-mode";

export const maxDuration = 60;

const BACKFILL_MAX = 4;

/** Owner only. Describe one frame again, or fill in the newest frames that only have a plain-rules caption. */
export async function POST(request: Request) {
  const denied = ownerOnly(await authorize(request));
  if (denied) return denied;
  if (await metadataOnly(await getStore())) return Response.json({ status: "metadata_only", message: "Metadata-only privacy mode is on, so no camera images are taken or sent. Turn it off in Settings to use this." }, { status: 409 });
  if (!rateLimit(`describe:${clientIp(request)}`, 6, 60_000)) {
    return json({ error: "Wait a moment before describing again." }, 429);
  }
  if (!aiConfigured()) return json({ status: "ai_off", message: "AI is switched off, so frames get the plain caption." });
  const body = (await request.json().catch(() => ({}))) as { eventId?: unknown; backfill?: unknown };
  const store = await getStore();

  if (typeof body.eventId === "string" && /^[a-z0-9_-]{1,80}$/i.test(body.eventId)) {
    const result = await redescribe(store, body.eventId);
    if (result.status === "ok") return json({ status: "ok", caption: result.caption });
    return json({ status: result.status, message: failureMessage(result) }, result.status === "failed" ? 502 : 200);
  }

  if (body.backfill === true) {
    const events = (await store.listEvents({ limit: 60 })).filter(
      (event) => event.snapshotKey && !event.snapshotKey.startsWith("demo/") && event.captionSource === "mock",
    );
    const done: { id: string; caption: string }[] = [];
    for (const event of events.slice(0, BACKFILL_MAX)) {
      const result = await redescribe(store, event.id);
      if (result.status === "ok" && result.caption) done.push({ id: event.id, caption: result.caption });
      else if (result.status === "failed") {
        if (result.zdrBlocked) return json({ status: "failed", message: ZDR_NEEDS_CREDIT_MESSAGE }, 502);
        break;
      }
    }
    return json({ status: "ok", described: done.length, remaining: Math.max(0, events.length - done.length), items: done });
  }

  const latest = (await store.listEvents({ limit: 30 })).find((event) => event.snapshotKey && !event.snapshotKey.startsWith("demo/"));
  if (!latest) return json({ status: "no_frame", message: "No frame yet." });
  const result = await redescribe(store, latest.id);
  if (result.status === "ok") return json({ status: "ok", caption: result.caption, eventId: latest.id });
  return json({ status: result.status, message: failureMessage(result) }, result.status === "failed" ? 502 : 200);
}

function failureMessage(result: { status: string; zdrBlocked?: boolean }): string {
  if (result.status === "no_frame") return "That frame is gone.";
  if (result.zdrBlocked) return ZDR_NEEDS_CREDIT_MESSAGE;
  return "The vision model could not describe that frame right now.";
}
