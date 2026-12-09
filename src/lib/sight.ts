import { readConfig } from "@/lib/config";
import { publishSnapCommand } from "@/lib/snap";
import { newId } from "@/lib/store-memory";
import type { MonitorEvent, PeekRequest, SnapRequest, Store } from "@/lib/types";

/** How long a pending Snap/Peek/sight request can claim the next snap upload. */
export const REQUEST_WINDOW_MS = 90_000;

export type SightRequest = {
  id: string;
  audioEventId: string;
  deviceId: string;
  requestedAt: string;
  status: "waiting" | "attached" | "failed";
  snapEventId: string | null;
};

const SIGHT_KEY = "sight_requests";
const AUDIO_SIGHT_CLASSES = new Set(["glass_break", "scream", "shout"]);

export function isAudioSightEvent(event: Pick<MonitorEvent, "source" | "objectClass">): boolean {
  return event.source === "audio" && Boolean(event.objectClass && AUDIO_SIGHT_CLASSES.has(event.objectClass));
}

async function readSight(store: Store): Promise<SightRequest[]> {
  const raw = await store.getKv(SIGHT_KEY);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as SightRequest[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function writeSight(store: Store, list: SightRequest[]): Promise<void> {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  await store.setKv(SIGHT_KEY, JSON.stringify(list.filter((item) => Date.parse(item.requestedAt) >= cutoff).slice(-50)));
}

export async function listSightRequests(store: Store): Promise<SightRequest[]> {
  return readSight(store);
}

function inWindow(requestedAt: string, receivedAt: Date): boolean {
  const age = receivedAt.getTime() - Date.parse(requestedAt);
  return age >= -5_000 && age <= REQUEST_WINDOW_MS;
}

/** The oldest Snap now request still waiting for its frame, if any. */
export async function snapNowPending(store: Store, deviceId: string, receivedAt: Date): Promise<SnapRequest | null> {
  const since = new Date(receivedAt.getTime() - REQUEST_WINDOW_MS).toISOString();
  const snaps = await store.listSnapsSince(deviceId, since);
  return (
    snaps
      .filter((snap) => (snap.status === "published" || snap.status === "pending") && !snap.eventId && inWindow(snap.requestedAt, receivedAt))
      .sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt))[0] ?? null
  );
}

export async function sightPending(store: Store, deviceId: string, receivedAt: Date): Promise<SightRequest | null> {
  const list = await readSight(store);
  return (
    list
      .filter((item) => item.deviceId === deviceId && item.status === "waiting" && inWindow(item.requestedAt, receivedAt))
      .sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt))[0] ?? null
  );
}

export type UploadRoute = { route: "snap"; sight: SightRequest | null; snap: SnapRequest | null } | { route: "peek"; peek: PeekRequest };

/**
 * Decide who gets a snap upload. The camera's snap recipient URL is fixed, so the frame cannot carry
 * the request id. Rule: a saved request (Snap now, or sound-plus-sight) always wins over Peek, so Peek
 * never swallows a frame someone wants kept. Peek only claims the frame when nothing else is waiting.
 */
export async function routeSnapUpload(store: Store, deviceId: string, receivedAt: Date): Promise<UploadRoute> {
  const sight = await sightPending(store, deviceId, receivedAt);
  if (sight) return { route: "snap", sight, snap: null };
  const snap = await snapNowPending(store, deviceId, receivedAt);
  if (snap) return { route: "snap", sight: null, snap };
  const since = new Date(receivedAt.getTime() - REQUEST_WINDOW_MS).toISOString();
  const peek = await store.claimWaitingPeek(deviceId, since).catch(() => null);
  if (peek) return { route: "peek", peek };
  return { route: "snap", sight: null, snap: null };
}

/** After a glass break, scream or shout: ask the camera for a frame and remember to attach its description. */
export async function requestSightForAudio(store: Store, audioEventId: string, now = new Date()): Promise<SightRequest | null> {
  const config = readConfig();
  const event = await store.getEvent(audioEventId);
  if (!event || !isAudioSightEvent(event)) return null;
  const request: SightRequest = {
    id: newId(),
    audioEventId,
    deviceId: event.deviceId || config.deviceId,
    requestedAt: now.toISOString(),
    status: "waiting",
    snapEventId: null,
  };
  const list = await readSight(store);
  list.push(request);
  await writeSight(store, list);
  const published = await publishSnapCommand(config, request.id, request.requestedAt);
  if (published.status !== "published") {
    request.status = "failed";
    await writeSight(store, list);
    await store.updateEvent(audioEventId, {
      payload: { ...event.payload, sight: { status: "failed", detail: published.detail } },
    });
    return request;
  }
  return request;
}

/** Attach the stored snap frame (and its description once ready) to the audio event. */
export async function attachSight(store: Store, sight: SightRequest, snapEventId: string): Promise<void> {
  const [audio, snap] = await Promise.all([store.getEvent(sight.audioEventId), store.getEvent(snapEventId)]);
  if (!audio || !snap) return;
  await store.updateEvent(audio.id, {
    snapshotKey: audio.snapshotKey ?? snap.snapshotKey,
    snapshotContentType: audio.snapshotContentType ?? snap.snapshotContentType,
    caption: snap.caption ?? audio.caption,
    captionSource: snap.caption ? snap.captionSource : audio.captionSource,
    captionStatus: snap.caption ? "ready" : audio.captionStatus,
    payload: { ...audio.payload, sight: { status: "attached", snapEventId, frameAt: snap.occurredAt } },
  });
  const list = await readSight(store);
  const found = list.find((item) => item.id === sight.id);
  if (found) {
    found.status = "attached";
    found.snapEventId = snapEventId;
    await writeSight(store, list);
  }
}

/** When a snap frame gets its description, copy it to any audio event that was waiting for this frame. */
export async function syncSightCaption(store: Store, snapEventId: string): Promise<void> {
  const list = await readSight(store);
  const matches = list.filter((item) => item.snapEventId === snapEventId);
  if (!matches.length) return;
  const snap = await store.getEvent(snapEventId);
  if (!snap?.caption) return;
  for (const item of matches) {
    const audio = await store.getEvent(item.audioEventId);
    if (!audio) continue;
    await store.updateEvent(audio.id, { caption: snap.caption, captionSource: snap.captionSource, captionStatus: "ready" });
  }
}
