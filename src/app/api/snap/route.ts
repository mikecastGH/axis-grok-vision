import { authorize, ownerOnly } from "@/lib/guard";
import { isDemoMode, readConfig } from "@/lib/config";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { publishSnapCommand, simulateDemoSnap, snapFrameState, waitForSnap } from "@/lib/snap";
import { getStore } from "@/lib/store";
import { metadataOnly } from "@/lib/metadata-mode";
import { newId } from "@/lib/store-memory";
import { imageUrlFor } from "@/lib/media";

export const maxDuration = 60;

export async function POST(request: Request) {
  const access = await authorize(request);
  if (access instanceof Response) return access;
  if (await metadataOnly(await getStore())) return Response.json({ status: "metadata_only", message: "Metadata-only privacy mode is on, so no camera images are taken or sent. Turn it off in Settings to use this." }, { status: 409 });
  if (!rateLimit(`snap:${clientIp(request)}`, 6, 60_000)) {
    return Response.json({ error: "Wait a moment before snapping again." }, { status: 429 });
  }
  const body = (await request.json().catch(() => ({}))) as { wait?: boolean; timeoutMs?: number };
  const config = readConfig();
  const store = await getStore();
  const requestId = newId();
  const requestedAt = new Date().toISOString();

  if (!config.emqxApiKey || !config.emqxApiSecret) {
    if (!isDemoMode()) {
      return Response.json(
        { status: "failed", requestId, published: false, message: "EMQX_API_KEY and EMQX_API_SECRET are not set, so Snap now cannot reach the broker." },
        { status: 503 },
      );
    }
    const eventId = await simulateDemoSnap(store, config.deviceId);
    const event = await store.getEvent(eventId);
    await store.insertSnap({
      id: requestId,
      deviceId: config.deviceId,
      topic: `axis/${config.deviceId}/cmd/snap`,
      requestedAt,
      status: "ready",
      emqxMessageId: null,
      eventId,
      detail: "Simulated because the broker API key is not set.",
    });
    return Response.json({
      status: "ready",
      requestId,
      published: false,
      simulated: true,
      eventId,
      caption: event?.caption ?? null,
      class: event?.aiClass ?? null,
      imageUrl: imageUrlFor(event?.snapshotKey ?? null),
      occurredAt: event?.occurredAt ?? requestedAt,
      message: "Demo mode simulated a snap. Connect the broker API key to ask the camera.",
    });
  }

  const published = await publishSnapCommand(config, requestId, requestedAt);
  await store.insertSnap({
    id: requestId,
    deviceId: config.deviceId,
    topic: `axis/${config.deviceId}/cmd/snap`,
    requestedAt,
    status: published.status === "published" ? "published" : published.status === "no_subscriber" ? "no_subscriber" : "failed",
    emqxMessageId: published.messageId,
    eventId: null,
    detail: published.detail,
  });
  if (published.status === "failed") {
    return Response.json({ status: "failed", requestId, published: false, message: published.detail }, { status: 502 });
  }
  if (published.status === "no_subscriber") {
    return Response.json({
      status: "no_subscriber",
      requestId,
      published: true,
      message: `Nothing is subscribed to axis/${config.deviceId}/cmd/snap. Check the camera's MQTT subscription and the snap rule.`,
    });
  }
  if (body.wait === false) {
    return Response.json({ status: "pending", requestId, published: true, message: "Snap command published." }, { status: 202 });
  }
  const timeout = Math.min(config.snapWaitMs, Math.max(0, body.timeoutMs ?? config.snapWaitMs));
  const eventId = timeout > 0 ? await waitForSnap(store, config.deviceId, requestedAt, timeout) : null;
  if (!eventId) {
    return Response.json(
      {
        status: "pending",
        requestId,
        published: true,
        message: "Snap command was published. No new frame arrived in time. The camera may still upload one; poll this request id.",
      },
      { status: 202 },
    );
  }
  const event = await store.getEvent(eventId);
  await store.updateSnap(requestId, { status: "ready", eventId });
  const frameState = snapFrameState(event);
  return Response.json({
    status: frameState === "describing" ? "describing" : "ready",
    requestId,
    published: true,
    eventId,
    caption: event?.caption ?? null,
    class: event?.aiClass ?? null,
    imageUrl: imageUrlFor(event?.snapshotKey ?? null),
    occurredAt: event?.occurredAt ?? null,
  });
}

export async function GET(request: Request) {
  const access = await authorize(request);
  const denied = ownerOnly(access);
  if (denied) return denied;
  const requestId = new URL(request.url).searchParams.get("requestId");
  if (!requestId) return Response.json({ error: "requestId is required." }, { status: 400 });
  const store = await getStore();
  const snap = await store.getSnap(requestId);
  if (!snap) return Response.json({ error: "Unknown snap." }, { status: 404 });
  const event = snap.eventId ? await store.getEvent(snap.eventId) : await store.findSnapEventSince(snap.deviceId, snap.requestedAt);
  if (event?.snapshotKey && snap.status !== "ready") {
    await store.updateSnap(requestId, { status: "ready", eventId: event.id });
  }
  if (!event?.snapshotKey) {
    return Response.json({ status: snap.status, requestId, message: snap.detail });
  }
  const frameState = snapFrameState(event);
  return Response.json({
    status: frameState === "describing" ? "describing" : "ready",
    requestId,
    eventId: event.id,
    caption: event.caption,
    class: event.aiClass,
    imageUrl: imageUrlFor(event.snapshotKey),
    occurredAt: event.occurredAt,
  });
}
