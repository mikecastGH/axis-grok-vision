import { readConfig, snapTopic, type AppConfig } from "@/lib/config";
import { newId } from "@/lib/store-memory";
import { sleep } from "@/lib/time";
import type { Store } from "@/lib/types";

export type PublishBody = {
  topic: string;
  payload: string;
  qos: 1;
  retain: false;
  payload_encoding: "plain";
};

export type PublishResult = {
  httpStatus: number;
  status: "published" | "no_subscriber" | "failed";
  messageId: string | null;
  detail: string;
};

export function buildPublishBody(topic: string, requestId: string, at: string): PublishBody {
  return {
    topic,
    payload: JSON.stringify({ action: "snap", requestId, at }),
    qos: 1,
    retain: false,
    payload_encoding: "plain",
  };
}

export async function publishSnapCommand(
  config: AppConfig,
  requestId: string,
  at: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PublishResult> {
  if (!config.emqxApiKey || !config.emqxApiSecret) {
    return { httpStatus: 0, status: "failed", messageId: null, detail: "EMQX_API_KEY and EMQX_API_SECRET are not set." };
  }
  if (!config.emqxApiBase) {
    return { httpStatus: 0, status: "failed", messageId: null, detail: "EMQX_API_BASE is not set." };
  }
  const topic = snapTopic(config.deviceId);
  const body = buildPublishBody(topic, requestId, at);
  const auth = Buffer.from(`${config.emqxApiKey}:${config.emqxApiSecret}`).toString("base64");
  let response: Response;
  try {
    response = await fetchImpl(`${config.emqxApiBase}/publish`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000),
    });
  } catch (error) {
    return {
      httpStatus: 0,
      status: "failed",
      messageId: null,
      detail: error instanceof Error ? error.message : "The broker request failed.",
    };
  }
  const text = await response.text();
  let parsed: { id?: string; message?: string } = {};
  try {
    parsed = JSON.parse(text) as { id?: string; message?: string };
  } catch {
    parsed = {};
  }
  if (response.status === 202 || parsed.message === "no_matching_subscribers") {
    return {
      httpStatus: response.status,
      status: "no_subscriber",
      messageId: parsed.id ?? null,
      detail: "EMQX accepted the publish, but no client is subscribed to the snap topic.",
    };
  }
  if (!response.ok) {
    return {
      httpStatus: response.status,
      status: "failed",
      messageId: null,
      detail: `EMQX returned ${response.status}.`,
    };
  }
  return { httpStatus: response.status, status: "published", messageId: parsed.id ?? null, detail: "Published." };
}

export async function waitForSnap(store: Store, deviceId: string, sinceIso: string, timeoutMs: number): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await store.findSnapEventSince(deviceId, sinceIso);
    if (found?.snapshotKey) return found.id;
    await sleep(400);
  }
  return null;
}

export async function simulateDemoSnap(store: Store, deviceId: string): Promise<string> {
  const latest = (await store.listEvents({ deviceId, limit: 20 })).find((event) => event.snapshotKey);
  const now = new Date().toISOString();
  const id = newId();
  await store.insertEvent({
    id,
    deviceId,
    topic: snapTopic(deviceId),
    receivedAt: now,
    occurredAt: now,
    source: "snap",
    objectClass: null,
    aiClass: latest?.aiClass ?? "nothing",
    state: null,
    scenario: "simulated-snap",
    kind: "snap",
    payload: { simulated: true },
    caption: latest?.caption ?? "Simulated snap. The camera is not connected, so this is the newest sample frame.",
    captionSource: "seed",
    captionStatus: "ready",
    snapshotKey: latest?.snapshotKey ?? "demo/latest.svg",
    snapshotContentType: "image/svg+xml",
    alertStatus: "suppressed",
    alertReason: "Manual snaps are not alerts.",
    dedupeKey: `sim-snap:${id}`,
    createdAt: now,
  });
  return id;
}

export function snapConfig(): AppConfig {
  return readConfig();
}

export type SnapFrameState = "ready" | "describing" | "pending";

/** Where a snap request is: no frame yet, frame stored but still being described, or described. */
export function snapFrameState(event: { snapshotKey: string | null; caption: string | null; captionStatus: string | null } | null): SnapFrameState {
  if (!event?.snapshotKey) return "pending";
  if (event.caption && event.captionStatus !== "pending") return "ready";
  return "describing";
}
