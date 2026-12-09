import type { AiClass, AlertStatus, MonitorEvent, Settings } from "@/lib/types";
import { isInactive } from "@/lib/parse";
import { isNightAt } from "@/lib/time";

const AUDIO_ALERTS = new Set(["glass_break", "scream", "shout"]);
const DEVICE_ALERTS = new Set(["tamper", "casing_open", "blocked", "redirected", "blur", "underexposed"]);
const VEHICLES = new Set(["car", "bus", "truck", "bike", "vehicle"]);

export type AlertDecision = {
  status: AlertStatus;
  reason: string;
  key: string | null;
};

export function provisionalClass(objectClass: string | null): AiClass | null {
  if (objectClass === "human") return "person";
  if (objectClass && VEHICLES.has(objectClass)) return "vehicle";
  return null;
}

export function visualClass(event: Pick<MonitorEvent, "aiClass" | "objectClass">): AiClass | null {
  return event.aiClass ?? provisionalClass(event.objectClass);
}

export function decideAlert(
  event: Pick<MonitorEvent, "kind" | "source" | "objectClass" | "aiClass" | "state" | "occurredAt">,
  settings: Settings,
  recent: { key: string; at: string }[],
): AlertDecision {
  if (event.kind === "periodic") {
    return { status: "suppressed", reason: "Periodic snapshots are recorded and not alerted.", key: null };
  }
  if (event.kind === "snap") {
    return { status: "suppressed", reason: "Manual snaps are not alerts.", key: null };
  }
  if (isInactive(event.state)) {
    return { status: "suppressed", reason: "The detection ended, so this is not a new alert.", key: null };
  }

  if (event.source === "audio" && event.objectClass && AUDIO_ALERTS.has(event.objectClass)) {
    return debounce(`audio:${event.objectClass}`, `Audio: ${label(event.objectClass)}`, settings, recent);
  }
  if (event.objectClass && DEVICE_ALERTS.has(event.objectClass)) {
    return debounce(`device:${event.objectClass}`, `The camera reported ${label(event.objectClass)}.`, settings, recent);
  }
  if (event.objectClass === "speech" || event.objectClass === "human_presence" || event.objectClass === "cough") {
    return { status: "suppressed", reason: "Speech and presence classes stay off for this home camera.", key: null };
  }
  if (event.objectClass === "level") {
    return { status: "suppressed", reason: "Adaptive audio spikes are stored and not alerted.", key: null };
  }

  const seen = visualClass(event);
  if (seen === "animal") {
    return {
      status: "suppressed",
      reason: "Vision classified this as an animal, so it does not raise a person alert.",
      key: null,
    };
  }
  if (seen === "nothing") {
    return { status: "suppressed", reason: "Vision did not see a person, vehicle, or delivery.", key: null };
  }
  if (seen === "person" || seen === "vehicle" || seen === "delivery") {
    const night = isNightAt(new Date(event.occurredAt), settings.nightStart, settings.nightEnd, settings.timezone);
    if (!night && !settings.away) {
      return { status: "suppressed", reason: "It is daytime and the house is not set to away.", key: null };
    }
    const why = settings.away && !night ? "Away mode is on." : "This is inside the night window.";
    return debounce(`visual:${seen}`, why, settings, recent);
  }

  return { status: "suppressed", reason: "This event is not an alert class.", key: null };
}

function debounce(key: string, reason: string, settings: Settings, recent: { key: string; at: string }[]): AlertDecision {
  const windowMs = settings.debounceMinutes * 60 * 1000;
  const now = Date.now();
  const hit = recent.find((item) => item.key === key && now - Date.parse(item.at) < windowMs);
  if (hit) {
    return { status: "debounced", reason: `A similar alert was already sent within ${settings.debounceMinutes} minutes.`, key };
  }
  return { status: "queued", reason, key };
}

function label(value: string): string {
  return value.replaceAll("_", " ");
}

export function alertSubject(event: Pick<MonitorEvent, "aiClass" | "objectClass" | "source">, timeLabel: string): string {
  const what = event.aiClass && event.aiClass !== "nothing" ? event.aiClass : event.objectClass?.replaceAll("_", " ") ?? event.source;
  return `Axis Grok Vision · ${what} · ${timeLabel}`;
}
