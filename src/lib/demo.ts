import { formatClock, zonedParts, zonedTimeToUtc } from "@/lib/time";
import type { MonitorEvent, Store } from "@/lib/types";

export async function seedDemoIfEmpty(store: Store): Promise<boolean> {
  if ((await store.countEvents()) > 0) return false;
  const settings = await store.getSettings();
  const zone = settings.timezone;
  const now = new Date();
  const at = (hour: number, minute: number) => lastPast(now, zone, hour, minute).toISOString();

  const person = event({
    id: "demo_person",
    at: at(23, 42),
    source: "aoa",
    objectClass: "human",
    aiClass: "person",
    caption: "A person walked up the front path and paused by the door.",
    image: "demo/person.svg",
    scenario: "yard",
    alertStatus: "sent",
    alertReason: "This is inside the night window.",
    kind: "event",
  });
  const vehicle = event({
    id: "demo_vehicle",
    at: at(1, 16),
    source: "aoa",
    objectClass: "car",
    aiClass: "vehicle",
    caption: "A car pulled into the driveway and left a few minutes later.",
    image: "demo/car.svg",
    scenario: "yard",
    alertStatus: "sent",
    alertReason: "This is inside the night window.",
    kind: "event",
  });
  const shout = event({
    id: "demo_shout",
    at: at(2, 17),
    source: "audio",
    objectClass: "shout",
    aiClass: "nothing",
    caption: "A shout was detected. The area itself looks empty.",
    image: "demo/quiet.svg",
    scenario: "audio",
    alertStatus: "sent",
    alertReason: "Audio: shout",
    kind: "event",
  });
  const fox = event({
    id: "demo_fox",
    at: at(3, 8),
    source: "aoa",
    objectClass: "human",
    aiClass: "animal",
    caption: "A fox crossed the yard and sniffed near the steps.",
    image: "demo/fox.svg",
    scenario: "yard",
    alertStatus: "suppressed",
    alertReason: "Vision classified this as an animal, so it does not raise a person alert.",
    kind: "event",
  });
  const delivery = event({
    id: "demo_delivery",
    at: at(6, 21),
    source: "aoa",
    objectClass: "human",
    aiClass: "delivery",
    caption: "A delivery driver left a box on the front step.",
    image: "demo/delivery.svg",
    scenario: "yard",
    alertStatus: "sent",
    alertReason: "This is inside the night window.",
    kind: "event",
  });
  const quiet = event({
    id: "demo_periodic",
    at: at(4, 0),
    source: "periodic",
    objectClass: null,
    aiClass: "nothing",
    caption: "A periodic snapshot. The yard is empty and the entry light is on.",
    image: "demo/quiet.svg",
    scenario: "periodic",
    alertStatus: "suppressed",
    alertReason: "Periodic snapshots are recorded and not alerted.",
    kind: "periodic",
  });
  const latest = event({
    id: "demo_latest",
    at: new Date(now.getTime() - 8 * 60 * 1000).toISOString(),
    source: "periodic",
    objectClass: null,
    aiClass: "nothing",
    caption: "A box is still on the front step. The front step is otherwise empty.",
    image: "demo/latest.svg",
    scenario: "periodic",
    alertStatus: "suppressed",
    alertReason: "Periodic snapshots are recorded and not alerted.",
    kind: "periodic",
  });

  for (const item of [person, vehicle, shout, fox, delivery, quiet, latest]) {
    await store.insertEvent(item);
    if (item.alertStatus === "sent") {
      await store.insertAlert({
        id: `alert_${item.id}`,
        eventId: item.id,
        channel: "email",
        status: "sent",
        subject: `Axis Grok Vision · ${item.aiClass ?? item.objectClass}`,
        body: item.caption ?? "",
        dedupeKey: `seed:${item.id}`,
        error: null,
        createdAt: item.occurredAt,
        sentAt: item.occurredAt,
      });
    }
  }

  const foxWhen = formatClock(fox.occurredAt, zone);
  const deliveryWhen = formatClock(delivery.occurredAt, zone);
  await store.insertStory({
    id: "demo_story",
    localDate: localDate(now, zone),
    periodStart: at(22, 0),
    periodEnd: at(7, 0),
    title: "Overnight camera recap",
    body: `A person came up the path late in the evening, and a car used the driveway after midnight. A shout was picked up with nobody in the frame. A fox crossed the yard at ${foxWhen} and was left as an animal, not a person alert. At ${deliveryWhen} a delivery driver left a box on the step. The newest frame still shows the box.`,
    frameEventIds: ["demo_person", "demo_fox", "demo_delivery"],
    emailStatus: "sent",
    createdAt: now.toISOString(),
  });
  const meta = await store.getMeta();
  await store.setMeta({ ...meta, demo: true });
  return true;
}

export async function clearDemo(store: Store): Promise<number> {
  const events = await store.listEvents({ limit: 500 });
  let removed = 0;
  for (const item of events) {
    if (!item.id.startsWith("demo_")) continue;
    await store.deleteEvent(item.id);
    removed += 1;
  }
  await store.deleteStory("demo_story");
  const meta = await store.getMeta();
  await store.setMeta({ ...meta, demo: false });
  return removed;
}

function lastPast(now: Date, zone: string, hour: number, minute: number): Date {
  const today = atOffset(now, zone, 0, hour, minute);
  if (today.getTime() < now.getTime() - 60_000) return today;
  return atOffset(now, zone, 1, hour, minute);
}

function atOffset(now: Date, zone: string, daysBack: number, hour: number, minute: number): Date {
  const parts = zonedParts(now, zone);
  const noon = zonedTimeToUtc(parts.year, parts.month, parts.day, 12, 0, zone);
  const shifted = zonedParts(new Date(noon.getTime() - daysBack * 24 * 60 * 60 * 1000), zone);
  return zonedTimeToUtc(shifted.year, shifted.month, shifted.day, hour, minute, zone);
}

function localDate(now: Date, zone: string): string {
  const parts = zonedParts(now, zone);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function event(input: {
  id: string;
  at: string;
  source: string;
  objectClass: string | null;
  aiClass: MonitorEvent["aiClass"];
  caption: string;
  image: string;
  scenario: string;
  alertStatus: MonitorEvent["alertStatus"];
  alertReason: string;
  kind: MonitorEvent["kind"];
}): MonitorEvent {
  return {
    id: input.id,
    deviceId: "front-cam",
    topic: `axis/front-cam/event/${input.source}`,
    receivedAt: input.at,
    occurredAt: input.at,
    source: input.source,
    objectClass: input.objectClass,
    aiClass: input.aiClass,
    state: "active",
    scenario: input.scenario,
    kind: input.kind,
    payload: { demo: true },
    caption: input.caption,
    captionSource: "seed",
    captionStatus: "ready",
    snapshotKey: input.image,
    snapshotContentType: "image/svg+xml",
    alertStatus: input.alertStatus,
    alertReason: input.alertReason,
    dedupeKey: `demo:${input.id}`,
    createdAt: input.at,
  };
}
