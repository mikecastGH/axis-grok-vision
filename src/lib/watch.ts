import { daylightOptions, isDaylight } from "@/lib/daylight";
import { eventInsights, type Confidence, type FrameInsights } from "@/lib/insights";
import { putMedia } from "@/lib/media";
import { getMedia } from "@/lib/media";
import { localDateString, zonedParts } from "@/lib/time";
import { newId } from "@/lib/store-memory";
import type { MonitorEvent, Store } from "@/lib/types";

const REFERENCE_KEY = "camera_reference_view";

export type InsightReading = { eventId: string; at: string; insights: FrameInsights; hasImage: boolean };

export async function getReferenceView(store: Store): Promise<string | null> {
  return store.getKv(REFERENCE_KEY);
}

export async function insightReadings(store: Store, sinceIso: string, limit = 600): Promise<InsightReading[]> {
  const events = await store.listEvents({ since: sinceIso, limit });
  return events
    .map((event) => {
      const insights = eventInsights(event);
      return insights ? { eventId: event.id, at: event.occurredAt, insights, hasImage: Boolean(event.snapshotKey) } : null;
    })
    .filter((item): item is InsightReading => item !== null)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** After a frame gets insights: set the reference view once (daylight), record package changes, keep the daily time-lapse frame. */
export async function afterInsights(store: Store, eventId: string): Promise<void> {
  const event = await store.getEvent(eventId);
  const insights = event ? eventInsights(event) : null;
  if (!event || !insights) return;
  if (insights.lighting === "day" && event.caption && !(await getReferenceView(store))) {
    await store.setKv(REFERENCE_KEY, event.caption.slice(0, 600));
  }
  await recordPackageChange(store, event, insights);
  await keepTimelapseFrame(store, event, insights);
}

export type PackageChange = { kind: "appeared" | "gone"; at: string; eventId: string; location: string };

const PACKAGE_KEY = "package_changes";

async function readPackageChanges(store: Store): Promise<PackageChange[]> {
  const raw = await store.getKv(PACKAGE_KEY);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as PackageChange[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * Package appeared/gone, using only confident sightings (present true/false with medium or high confidence).
 * Low-confidence or unknown readings do not change the state.
 */
export function packageTransitions(readings: InsightReading[]): PackageChange[] {
  const changes: PackageChange[] = [];
  let state: boolean | null = null;
  for (const reading of readings) {
    const pkg = reading.insights.package;
    if (pkg.present === null || pkg.confidence === "low") continue;
    if (state === null) {
      state = pkg.present;
      if (pkg.present) changes.push({ kind: "appeared", at: reading.at, eventId: reading.eventId, location: pkg.location });
      continue;
    }
    if (pkg.present !== state) {
      state = pkg.present;
      changes.push({ kind: pkg.present ? "appeared" : "gone", at: reading.at, eventId: reading.eventId, location: pkg.location });
    }
  }
  return changes;
}

async function recordPackageChange(store: Store, event: MonitorEvent, insights: FrameInsights): Promise<void> {
  const since = new Date(Date.parse(event.occurredAt) - 3 * 24 * 60 * 60 * 1000).toISOString();
  const readings = await insightReadings(store, since);
  const transitions = packageTransitions(readings);
  const latest = transitions[transitions.length - 1];
  if (!latest || latest.eventId !== event.id) return;
  const stored = await readPackageChanges(store);
  if (stored.some((change) => change.eventId === event.id)) return;
  stored.push(latest);
  await store.setKv(PACKAGE_KEY, JSON.stringify(stored.slice(-60)));
  await packageAlert(store, event, latest).catch(() => undefined);
  void insights;
}

/**
 * Optional package alert, using the same rules as other visual alerts: only at night or while away,
 * debounced by the settings' debounce window. Email goes out only if email is configured.
 */
async function packageAlert(store: Store, event: MonitorEvent, change: PackageChange): Promise<void> {
  const settings = await store.getSettings();
  const { isNightAt } = await import("@/lib/time");
  const night = isNightAt(new Date(change.at), settings.nightStart, settings.nightEnd, settings.timezone);
  const key = `package:${change.kind}`;
  let status: "queued" | "suppressed" | "debounced";
  let reason: string;
  if (!night && !settings.away) {
    status = "suppressed";
    reason = "It is daytime and the house is not set to away.";
  } else {
    const since = new Date(Date.now() - settings.debounceMinutes * 60 * 1000).toISOString();
    const recent = await store.recentAlertKeys(since);
    const hit = recent.find((item) => item.key === key && Date.now() - Date.parse(item.at) < settings.debounceMinutes * 60 * 1000);
    status = hit ? "debounced" : "queued";
    reason = hit ? "A similar package alert was already sent recently." : settings.away && !night ? "Away mode is on." : "This is inside the night window.";
  }
  const subject = change.kind === "appeared" ? "Package appeared at the entry" : "Package is gone from the entry";
  const body = `${subject}${change.location ? ` (${change.location})` : ""}. ${reason}`;
  const { mailConfigured, getMailer, escapeHtml } = await import("@/lib/mail");
  const to = settings.alertEmail || process.env.ALERT_EMAIL_TO || "";
  const canSend = status === "queued" && Boolean(to) && mailConfigured();
  const alertId = newId();
  await store.insertAlert({
    id: alertId,
    eventId: event.id,
    channel: "email",
    status: status === "queued" ? "queued" : "skipped",
    subject,
    body,
    dedupeKey: key,
    error: status === "queued" ? (canSend ? null : "Email is not configured, so this alert is queued.") : reason,
    createdAt: new Date().toISOString(),
    sentAt: null,
  });
  if (!canSend) return;
  try {
    const media = event.snapshotKey ? await getMedia(event.snapshotKey) : null;
    await getMailer().send({
      to,
      subject,
      text: body,
      html: `<p>${escapeHtml(body)}</p>`,
      attachments: media ? [{ filename: "snapshot.jpg", content: media.bytes, contentType: media.contentType }] : undefined,
    });
    await store.updateAlert(alertId, { status: "sent", sentAt: new Date().toISOString(), error: null });
  } catch (error) {
    await store.updateAlert(alertId, { status: "failed", error: error instanceof Error ? error.message : "Email failed" });
  }
}

export async function packageState(store: Store, now = new Date()): Promise<{ present: boolean | null; since: string | null; location: string; changes: PackageChange[]; lastReadingAt: string | null }> {
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const readings = await insightReadings(store, since);
  const confident = readings.filter((r) => r.insights.package.present !== null && r.insights.package.confidence !== "low");
  const transitions = packageTransitions(readings);
  const last = confident[confident.length - 1] ?? null;
  const lastChange = transitions[transitions.length - 1] ?? null;
  return {
    present: last ? last.insights.package.present : null,
    since: lastChange && last && lastChange.kind === (last.insights.package.present ? "appeared" : "gone") ? lastChange.at : null,
    location: last?.insights.package.location ?? "",
    changes: transitions.slice(-6).reverse(),
    lastReadingAt: readings.length ? readings[readings.length - 1].at : null,
  };
}

const TIMELAPSE_TARGET_HOUR = 12;

/** Keep one daylight frame per local day, the one closest to midday, copied to its own Blob key. */
export async function keepTimelapseFrame(store: Store, event: MonitorEvent, insights: FrameInsights): Promise<void> {
  if (!event.snapshotKey || event.snapshotKey.startsWith("demo/") || event.snapshotKey.startsWith("timelapse/")) return;
  if (event.kind !== "periodic" && event.kind !== "snap") return;
  if (insights.lighting !== "day") return;
  const { readConfig } = await import("@/lib/config");
  const { timezone } = readConfig();
  const at = new Date(event.occurredAt);
  if (!isDaylight(at, timezone, daylightOptions())) return;
  const parts = zonedParts(at, timezone);
  const minutes = parts.hour * 60 + parts.minute;
  const distance = Math.abs(minutes - TIMELAPSE_TARGET_HOUR * 60);
  if (distance > 4 * 60) return;
  const localDate = localDateString(at, timezone);
  const existing = (await store.listTimelapse(400)).find((frame) => frame.localDate === localDate);
  if (existing) {
    const prev = zonedParts(new Date(existing.capturedAt), timezone);
    const prevDistance = Math.abs(prev.hour * 60 + prev.minute - TIMELAPSE_TARGET_HOUR * 60);
    if (prevDistance <= distance) return;
  }
  const media = await getMedia(event.snapshotKey);
  if (!media) return;
  const key = `timelapse/${localDate}.jpg`;
  await putMedia(key, media.bytes, media.contentType || "image/jpeg");
  if (existing && existing.snapshotKey !== key) {
    const { deleteMedia } = await import("@/lib/media");
    await deleteMedia(existing.snapshotKey, { caller: "timelapse" });
  }
  await store.upsertTimelapse({
    localDate,
    deviceId: event.deviceId,
    eventId: event.id,
    snapshotKey: key,
    capturedAt: event.occurredAt,
    createdAt: new Date().toISOString(),
  });
}

export type CheckFlag = { key: string; label: string; value: boolean | null; at: string | null; confidence?: Confidence };

/** Latest known value for each leave-it-on check, skipping unknowns. */
export function latestChecks(readings: InsightReading[]): CheckFlag[] {
  const pick = (get: (r: FrameInsights) => boolean | null) => {
    for (let i = readings.length - 1; i >= 0; i -= 1) {
      const value = get(readings[i].insights);
      if (value !== null) return { value, at: readings[i].at };
    }
    return { value: null, at: null };
  };
  const lights = pick((i) => i.checks.lights_on_in_daylight);
  const garage = pick((i) => i.checks.garage_open_after_dark);
  const bins = pick((i) => i.checks.bins_at_curb);
  return [
    { key: "lights", label: "Exterior lights on in daylight", ...lights },
    { key: "garage", label: "Garage door open after dark", ...garage },
    { key: "bins", label: "Bins at the curb", ...bins },
  ];
}

export type HealthItem = { key: string; label: string; value: boolean | null; at: string | null };

export function latestHealth(readings: InsightReading[]): { items: HealthItem[]; framing: { value: "same" | "changed" | "unknown"; at: string | null }; note: string } {
  const pick = (get: (r: FrameInsights) => boolean | null) => {
    for (let i = readings.length - 1; i >= 0; i -= 1) {
      const value = get(readings[i].insights);
      if (value !== null) return { value, at: readings[i].at };
    }
    return { value: null, at: null };
  };
  let framing: { value: "same" | "changed" | "unknown"; at: string | null } = { value: "unknown", at: null };
  for (let i = readings.length - 1; i >= 0; i -= 1) {
    const value = readings[i].insights.health.framing;
    if (value !== "unknown") {
      framing = { value, at: readings[i].at };
      break;
    }
  }
  const note = readings.length ? readings[readings.length - 1].insights.health.note : "";
  return {
    items: [
      { key: "lens", label: "Lens dirty or smudged", ...pick((i) => i.health.lens_dirty) },
      { key: "web", label: "Spider web", ...pick((i) => i.health.spider_web) },
      { key: "precip", label: "Snow, rain or ice on housing", ...pick((i) => i.health.precipitation_on_housing) },
      { key: "glare", label: "Glare", ...pick((i) => i.health.glare) },
    ],
    framing,
    note,
  };
}

export type WildlifeEntry = { species: string; confidence: Confidence; at: string; eventId: string };

export function wildlifeDiary(readings: InsightReading[], sinceMs: number, now = new Date()): { entries: WildlifeEntry[]; weekly: { species: string; count: number }[] } {
  const entries: WildlifeEntry[] = [];
  for (const reading of readings) {
    if (now.getTime() - Date.parse(reading.at) > sinceMs) continue;
    for (const animal of reading.insights.animals) {
      entries.push({ species: animal.species, confidence: animal.confidence, at: reading.at, eventId: reading.eventId });
    }
  }
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.species, (counts.get(entry.species) ?? 0) + 1);
  const weekly = [...counts.entries()].map(([species, count]) => ({ species, count })).sort((a, b) => b.count - a.count || a.species.localeCompare(b.species));
  return { entries: entries.reverse(), weekly };
}

export async function listPackageChanges(store: Store): Promise<PackageChange[]> {
  return (await readPackageChanges(store)).slice().reverse();
}

export type WatchState = {
  package: Awaited<ReturnType<typeof packageState>>;
  checks: CheckFlag[];
  health: ReturnType<typeof latestHealth>;
  wildlife: ReturnType<typeof wildlifeDiary>;
  changed: import("@/lib/changed").WhatChanged;
  readings: number;
  timelapseCount: number;
  /** Things that need attention right now, for the dashboard "Heads up" card. */
  alerts: string[];
};

/** Everything the Watch page and the dashboard heads-up card show, built from stored readings only (no model calls). */
export async function getWatchState(store: Store, now = new Date()): Promise<WatchState> {
  const { readConfig } = await import("@/lib/config");
  const { whatChanged } = await import("@/lib/changed");
  const { timezone } = readConfig();
  const week = 7 * 24 * 60 * 60 * 1000;
  const since = new Date(now.getTime() - week).toISOString();
  const [readings, pkg, scenes, timelapse] = await Promise.all([
    insightReadings(store, since),
    packageState(store, now),
    store.listScenes(new Date(now.getTime() - 4 * 86_400_000).toISOString(), 200),
    store.listTimelapse(400),
  ]);
  // Flags use only the last 12 hours of readings so a stale value does not nag.
  const recent = readings.filter((r) => now.getTime() - Date.parse(r.at) < 12 * 60 * 60 * 1000);
  const checks = latestChecks(recent);
  const health = latestHealth(readings.filter((r) => now.getTime() - Date.parse(r.at) < 3 * 24 * 60 * 60 * 1000));
  const alerts: string[] = [];
  if (pkg.present === true && pkg.lastReadingAt && now.getTime() - Date.parse(pkg.lastReadingAt) < 12 * 60 * 60 * 1000) {
    alerts.push(`A package looks to be at the entry${pkg.location ? ` (${pkg.location})` : ""}.`);
  }
  for (const check of checks) {
    if (check.key === "lights" && check.value === true) alerts.push("Exterior lights look on in daylight.");
    if (check.key === "garage" && check.value === true) alerts.push("Garage door looks open after dark.");
    if (check.key === "bins" && check.value === true) alerts.push("Bins look to be at the curb.");
  }
  if (health.framing.value === "changed") alerts.push("The camera view looks different from its usual framing.");
  const bad = health.items.filter((item) => item.value === true).map((item) => item.label.toLowerCase());
  if (bad.length) alerts.push(`Camera health: ${bad.join(", ")}.`);
  return {
    package: pkg,
    checks,
    health,
    wildlife: wildlifeDiary(readings, week, now),
    changed: whatChanged(scenes, timezone, now),
    readings: readings.length,
    timelapseCount: timelapse.length,
    alerts,
  };
}
