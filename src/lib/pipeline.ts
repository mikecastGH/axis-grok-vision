import { metadataOnly } from "@/lib/metadata-mode";
import { alertSubject, decideAlert } from "@/lib/alerts";
import { describeError, isZdrBlocked } from "@/lib/ai";
import { describeFrame } from "@/lib/caption";
import { readConfig } from "@/lib/config";
import { escapeHtml, getMailer, mailConfigured } from "@/lib/mail";
import { deleteMedia, getMedia } from "@/lib/media";
import { finishPeek } from "@/lib/peek";
import { attachSight, routeSnapUpload, syncSightCaption, type SightRequest } from "@/lib/sight";
import { cleanInsights } from "@/lib/insights";
import { afterInsights, getReferenceView } from "@/lib/watch";
import { scheduleAfter } from "@/lib/after";
import { parseMqttBody } from "@/lib/parse";
import { newId } from "@/lib/store-memory";
import { formatClock } from "@/lib/time";
import type { AiClass, EventKind, MonitorEvent, SnapRequest, Store } from "@/lib/types";

const LINK_WINDOW_MS = 90_000;

export async function ingestMqtt(store: Store, raw: unknown, receivedAt = new Date()): Promise<{ id: string; duplicate: boolean }> {
  const config = readConfig();
  const parsed = parseMqttBody(raw, { fallbackDeviceId: config.deviceId, receivedAt });
  const existing = await store.findByDedupe(parsed.dedupeKey);
  if (existing) return { id: existing.id, duplicate: true };

  const placeholder = await store.findPlaceholder({ deviceId: parsed.deviceId, at: parsed.occurredAt, windowMs: LINK_WINDOW_MS });
  if (placeholder) {
    await store.updateEvent(placeholder.id, {
      topic: parsed.topic,
      deviceId: parsed.deviceId,
      occurredAt: parsed.occurredAt,
      source: parsed.source,
      objectClass: parsed.objectClass,
      state: parsed.state,
      scenario: parsed.scenario,
      kind: "event",
      payload: parsed.payload,
      dedupeKey: parsed.dedupeKey,
      alertStatus: "pending",
      captionStatus: placeholder.captionSource === "model" ? placeholder.captionStatus : "pending",
    });
    return { id: placeholder.id, duplicate: false };
  }
  const now = receivedAt.toISOString();
  const event: MonitorEvent = {
    id: newId(),
    deviceId: parsed.deviceId,
    topic: parsed.topic,
    receivedAt: now,
    occurredAt: parsed.occurredAt,
    source: parsed.source,
    objectClass: parsed.objectClass,
    aiClass: null,
    state: parsed.state,
    scenario: parsed.scenario,
    kind: "event",
    payload: parsed.payload,
    caption: null,
    captionSource: null,
    captionStatus: null,
    snapshotKey: null,
    snapshotContentType: null,
    alertStatus: "pending",
    alertReason: null,
    dedupeKey: parsed.dedupeKey,
    createdAt: now,
  };
  const inserted = await store.insertEvent(event);
  if (inserted === "duplicate") {
    const again = await store.findByDedupe(parsed.dedupeKey);
    return { id: again?.id ?? event.id, duplicate: true };
  }
  return { id: event.id, duplicate: false };
}

export async function ingestSnapshot(
  store: Store,
  input: { bytes: Buffer; contentType: string; kind: EventKind; deviceId?: string; receivedAt?: Date },
): Promise<{ id: string; peek?: boolean }> {
  const config = readConfig();
  const receivedAt = input.receivedAt ?? new Date();
  const deviceId = input.deviceId || config.deviceId;
  let sightForUpload: SightRequest | null = null;
  let snapForUpload: SnapRequest | null = null;
  if (input.kind === "snap") {
    const routed = await routeSnapUpload(store, deviceId, receivedAt);
    const peek = routed.route === "peek" ? routed.peek : null;
    if (routed.route === "snap") {
      sightForUpload = routed.sight;
      snapForUpload = routed.snap;
    }
    if (peek) {
      // Peek: keep the frame in memory only. No Blob write, no event row.
      await scheduleAfter(() => finishPeek(store, peek, { bytes: input.bytes, contentType: input.contentType, receivedAt }));
      return { id: peek.id, peek: true };
    }
  }

  const key = `snaps/${deviceId}/${newId()}.jpg`;
  await putSnapshot(key, input.bytes, input.contentType);

  if (input.kind === "periodic" || input.kind === "snap") {
    const event = baseEvent({
      deviceId,
      topic: `axis/${deviceId}/${input.kind}`,
      occurredAt: receivedAt.toISOString(),
      source: input.kind,
      kind: input.kind,
      snapshotKey: key,
      snapshotContentType: input.contentType,
    });
    await store.insertEvent(event);
    if (sightForUpload) await attachSight(store, sightForUpload, event.id).catch(() => undefined);
    // Link the frame to the Snap now request right away so a following upload can go to a waiting Peek.
    if (snapForUpload) await store.updateSnap(snapForUpload.id, { status: "ready", eventId: event.id }).catch(() => undefined);
    return { id: event.id };
  }

  const linked = await store.findUnlinkedEvent({ deviceId, at: receivedAt.toISOString(), windowMs: LINK_WINDOW_MS });
  if (linked) {
    if (linked.snapshotKey) await deleteMedia(linked.snapshotKey);
    await store.updateEvent(linked.id, {
      snapshotKey: key,
      snapshotContentType: input.contentType,
      captionStatus: "pending",
    });
    return { id: linked.id };
  }

  const placeholder = baseEvent({
    deviceId,
    topic: `axis/${deviceId}/snapshot`,
    occurredAt: receivedAt.toISOString(),
    source: "snapshot",
    kind: "event",
    snapshotKey: key,
    snapshotContentType: input.contentType,
  });
  await store.insertEvent(placeholder);
  return { id: placeholder.id };
}

export async function captionAndFinalize(store: Store, eventId: string): Promise<void> {
  const event = await store.getEvent(eventId);
  if (event?.snapshotKey && (await metadataOnly(store))) {
    // Metadata-only mode: no image is sent to the model.
    if (event.captionStatus === "pending") await store.updateEvent(eventId, { captionStatus: "skipped" });
    await finalizeAlert(store, eventId);
    return;
  }
  if (!event?.snapshotKey) {
    await finalizeAlert(store, eventId);
    return;
  }
  if (event.captionStatus === "ready" && (event.captionSource === "model" || event.captionSource === "seed")) {
    await finalizeAlert(store, eventId);
    return;
  }
  const media = await getMedia(event.snapshotKey);
  if (!media) {
    await store.updateEvent(eventId, { captionStatus: "skipped" });
    await finalizeAlert(store, eventId);
    return;
  }
  const reference = await getReferenceView(store);
  const described = await describeFrame(media.bytes, media.contentType, event, { reference });
  const fresh = (await store.getEvent(eventId)) ?? event;
  const insights = described.source === "model" ? cleanInsights(described.insights, event.occurredAt) : null;
  await store.updateEvent(eventId, {
    caption: described.caption,
    aiClass: described.class,
    captionSource: described.source,
    captionStatus: "ready",
    ...(insights ? { payload: { ...fresh.payload, insights } } : {}),
  });
  if (insights) await afterInsights(store, eventId).catch((error) => console.error(JSON.stringify({ msg: "insights_followup_failed", error: describeError(error) })));
  await syncSightCaption(store, eventId).catch(() => undefined);
  await finalizeAlert(store, eventId);
}

/**
 * Describe a frame again. Used for the on-demand "Describe again" button and to backfill
 * frames that only got the plain-rules caption. Does not touch alerts.
 */
export async function redescribe(
  store: Store,
  eventId: string,
): Promise<{ status: "ok" | "failed" | "no_frame"; caption?: string; zdrBlocked?: boolean }> {
  const event = await store.getEvent(eventId);
  if (!event?.snapshotKey) return { status: "no_frame" };
  const media = await getMedia(event.snapshotKey);
  if (!media) return { status: "no_frame" };
  let described: Awaited<ReturnType<typeof describeFrame>>;
  try {
    described = await describeFrame(media.bytes, media.contentType, event, { strict: true, reference: await getReferenceView(store) });
  } catch (error) {
    return { status: "failed", zdrBlocked: isZdrBlocked(error) };
  }
  if (described.source !== "model") return { status: "failed" };
  const insights = cleanInsights(described.insights, event.occurredAt);
  await store.updateEvent(eventId, {
    caption: described.caption,
    aiClass: described.class,
    captionSource: "model",
    captionStatus: "ready",
    ...(insights ? { payload: { ...event.payload, insights } } : {}),
  });
  if (insights) await afterInsights(store, eventId).catch(() => undefined);
  return { status: "ok", caption: described.caption };
}

export async function applyVision(
  store: Store,
  eventId: string,
  result: { caption: string; class: AiClass; source?: "model" | "mock" | "seed" },
): Promise<void> {
  await store.updateEvent(eventId, {
    caption: result.caption,
    aiClass: result.class,
    captionSource: result.source ?? "model",
    captionStatus: "ready",
  });
  await finalizeAlert(store, eventId);
}

export async function finalizeAlert(store: Store, eventId: string): Promise<void> {
  const event = await store.getEvent(eventId);
  if (!event) return;
  if (event.snapshotKey && event.captionStatus === "pending") return;
  if (event.alertStatus === "sent" || event.alertStatus === "debounced" || event.alertStatus === "suppressed") return;

  const settings = await store.getSettings();
  const since = new Date(Date.now() - settings.debounceMinutes * 60 * 1000).toISOString();
  const recent = await store.recentAlertKeys(since);
  const decision = decideAlert(event, settings, recent);

  if (decision.status !== "queued") {
    await store.updateEvent(eventId, { alertStatus: decision.status, alertReason: decision.reason });
    if (event.alertStatus === "queued") {
      const open = await store.alertsForEvent(eventId);
      for (const alert of open) {
        if (alert.status === "queued") await store.updateAlert(alert.id, { status: "skipped", error: decision.reason });
      }
    }
    return;
  }

  if (event.alertStatus === "queued") return;

  const timeLabel = formatClock(event.occurredAt, settings.timezone);
  const subject = alertSubject(event, timeLabel);
  const caption = event.caption ?? "A snapshot was not attached yet.";
  const text = `${caption}\n\n${timeLabel}. ${decision.reason}\nOpen the Axis Grok Vision dashboard to see the frame.`;
  const html = `<p>${escapeHtml(caption)}</p><p>${escapeHtml(timeLabel)}. ${escapeHtml(decision.reason)}</p>`;
  const to = settings.alertEmail || process.env.ALERT_EMAIL_TO || "";
  const alertId = newId();
  const canSend = Boolean(to) && mailConfigured();
  await store.insertAlert({
    id: alertId,
    eventId,
    channel: "email",
    status: canSend ? "queued" : "queued",
    subject,
    body: text,
    dedupeKey: decision.key ?? "alert",
    error: canSend ? null : "Email is not configured, so this alert is queued.",
    createdAt: new Date().toISOString(),
    sentAt: null,
  });
  await store.updateEvent(eventId, { alertStatus: "queued", alertReason: decision.reason });

  if (!to || !canSend) return;
  try {
    const media = event.snapshotKey ? await getMedia(event.snapshotKey) : null;
    await getMailer().send({
      to,
      subject,
      text,
      html,
      attachments: media ? [{ filename: "snapshot.jpg", content: media.bytes, contentType: media.contentType }] : undefined,
    });
    await store.updateAlert(alertId, { status: "sent", sentAt: new Date().toISOString(), error: null });
    await store.updateEvent(eventId, { alertStatus: "sent" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Email failed";
    await store.updateAlert(alertId, { status: "failed", error: message });
    await store.updateEvent(eventId, { alertStatus: "failed", alertReason: message });
  }
}

function baseEvent(input: {
  deviceId: string;
  topic: string;
  occurredAt: string;
  source: string;
  kind: EventKind;
  snapshotKey: string;
  snapshotContentType: string;
}): MonitorEvent {
  const now = new Date().toISOString();
  return {
    id: newId(),
    deviceId: input.deviceId,
    topic: input.topic,
    receivedAt: now,
    occurredAt: input.occurredAt,
    source: input.source,
    objectClass: null,
    aiClass: null,
    state: null,
    scenario: null,
    kind: input.kind,
    payload: {},
    caption: null,
    captionSource: null,
    captionStatus: "pending",
    snapshotKey: input.snapshotKey,
    snapshotContentType: input.snapshotContentType,
    alertStatus: "pending",
    alertReason: null,
    dedupeKey: `snap:${input.snapshotKey}`,
    createdAt: now,
  };
}

async function putSnapshot(key: string, bytes: Buffer, contentType: string): Promise<void> {
  const { putMedia } = await import("@/lib/media");
  await putMedia(key, bytes, contentType);
}
