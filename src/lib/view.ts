import { imageUrlFor } from "@/lib/media";
import type { MonitorEvent, Story } from "@/lib/types";

export type EventView = {
  id: string;
  occurredAt: string;
  source: string;
  objectClass: string | null;
  aiClass: string | null;
  kind: string;
  caption: string | null;
  alertStatus: string;
  alertReason: string | null;
  imageUrl: string | null;
  scenario: string | null;
  /** Camera analytics tags from a matching object track (text only), when one exists. */
  tags?: string | null;
};

export function toEventView(event: MonitorEvent): EventView {
  return {
    id: event.id,
    occurredAt: event.occurredAt,
    source: event.source,
    objectClass: event.objectClass,
    aiClass: event.aiClass,
    kind: event.kind,
    caption: event.caption,
    alertStatus: event.alertStatus,
    alertReason: event.alertReason,
    imageUrl: imageUrlFor(event.snapshotKey),
    scenario: event.scenario,
  };
}

export type StoryView = {
  id: string;
  title: string;
  body: string;
  localDate: string;
  frames: EventView[];
};

export function toStoryView(story: Story, events: MonitorEvent[]): StoryView {
  const byId = new Map(events.map((event) => [event.id, event]));
  return {
    id: story.id,
    title: story.title,
    body: story.body,
    localDate: story.localDate,
    frames: story.frameEventIds.map((id) => byId.get(id)).filter((event): event is MonitorEvent => Boolean(event)).map(toEventView),
  };
}

export function matchesFilter(event: EventView, filter: string | undefined): boolean {
  switch (filter) {
    case "people":
      return event.aiClass === "person";
    case "vehicles":
      return event.aiClass === "vehicle";
    case "animals":
      return event.aiClass === "animal";
    case "deliveries":
      return event.aiClass === "delivery";
    case "sounds":
      return event.source === "audio";
    case "quiet":
      return event.kind === "periodic";
    default:
      return true;
  }
}
