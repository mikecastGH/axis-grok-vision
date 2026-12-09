import { randomUUID } from "node:crypto";
import { DEFAULT_TIMEZONE } from "@/lib/config";
import type { EventFilter, MonitorEvent, SceneHourly, SceneTrack, Settings, Store, StoreData, TimelapseFrame } from "@/lib/types";

type Extra = { kv: Record<string, string>; timelapse: TimelapseFrame[]; sceneTracks: SceneTrack[]; sceneHourly: SceneHourly[] };
type ExtraData = StoreData & Partial<Extra>;
function extra(data: StoreData): Extra {
  const bag = data as ExtraData;
  bag.kv ??= {};
  bag.timelapse ??= [];
  bag.sceneTracks ??= [];
  bag.sceneHourly ??= [];
  return bag as Extra;
}

const DEFAULT_SETTINGS: Settings = {
  away: false,
  nightStart: "22:00",
  nightEnd: "07:00",
  timezone: DEFAULT_TIMEZONE,
  debounceMinutes: 10,
  alertEmail: "",
};

export function emptyStoreData(settings: Settings = DEFAULT_SETTINGS): StoreData {
  return {
    events: [],
    alerts: [],
    stories: [],
    settings: { ...settings },
    snaps: [],
    meta: { demo: false, sessionVersion: 1 },
    loginAttempts: [],
  };
}

export function createMemoryStore(initial?: StoreData, onChange?: (data: StoreData) => void): Store {
  const data = normalizeStore(initial ? structuredClone(initial) : emptyStoreData());
  const touch = () => onChange?.(structuredClone(data));

  return {
    async getSettings() {
      return { ...data.settings };
    },
    async updateSettings(patch) {
      data.settings = { ...data.settings, ...patch };
      touch();
      return { ...data.settings };
    },
    async countEvents() {
      return data.events.length;
    },
    async insertEvent(event) {
      if (data.events.some((item) => item.dedupeKey === event.dedupeKey)) return "duplicate";
      data.events.push(structuredClone(event));
      touch();
      return "created";
    },
    async updateEvent(id, patch) {
      const index = data.events.findIndex((item) => item.id === id);
      if (index < 0) return null;
      data.events[index] = { ...data.events[index], ...patch, id };
      touch();
      return structuredClone(data.events[index]);
    },
    async getEvent(id) {
      const found = data.events.find((item) => item.id === id);
      return found ? structuredClone(found) : null;
    },
    async findByDedupe(key) {
      const found = data.events.find((item) => item.dedupeKey === key);
      return found ? structuredClone(found) : null;
    },
    async listEvents(filter = {}) {
      return data.events
        .filter((event) => matches(event, filter))
        .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
        .slice(0, filter.limit ?? 100)
        .map((event) => structuredClone(event));
    },
    async findUnlinkedEvent({ deviceId, at, windowMs }) {
      return nearest(data.events, {
        deviceId,
        at,
        windowMs,
        where: (event) => event.kind === "event" && event.source !== "snapshot" && !event.snapshotKey,
      });
    },
    async findPlaceholder({ deviceId, at, windowMs }) {
      return nearest(data.events, {
        deviceId,
        at,
        windowMs,
        where: (event) => event.source === "snapshot" && Boolean(event.snapshotKey),
      });
    },
    async deleteEvent(id) {
      const before = data.events.length;
      data.events = data.events.filter((event) => event.id !== id);
      data.alerts = data.alerts.filter((alert) => alert.eventId !== id);
      if (data.events.length !== before) touch();
    },
    async insertAlert(alert) {
      data.alerts.push(structuredClone(alert));
      touch();
    },
    async updateAlert(id, patch) {
      const index = data.alerts.findIndex((alert) => alert.id === id);
      if (index < 0) return;
      data.alerts[index] = { ...data.alerts[index], ...patch, id };
      touch();
    },
    async recentAlertKeys(sinceIso) {
      const since = Date.parse(sinceIso);
      return data.alerts
        .filter((alert) => (alert.status === "queued" || alert.status === "sent") && Date.parse(alert.createdAt) >= since)
        .map((alert) => ({ key: alert.dedupeKey, at: alert.createdAt }));
    },
    async alertsForEvent(eventId) {
      return data.alerts.filter((alert) => alert.eventId === eventId).map((alert) => structuredClone(alert));
    },
    async insertStory(story) {
      data.stories.push(structuredClone(story));
      touch();
    },
    async latestStory() {
      const story = [...data.stories].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      return story ? structuredClone(story) : null;
    },
    async storyForLocalDate(localDate) {
      const story = data.stories.find((item) => item.localDate === localDate);
      return story ? structuredClone(story) : null;
    },
    async listStories(limit = 14) {
      return [...data.stories]
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, limit)
        .map((story) => structuredClone(story));
    },
    async deleteStory(id) {
      data.stories = data.stories.filter((story) => story.id !== id);
      touch();
    },
    async insertSnap(request) {
      data.snaps.push(structuredClone(request));
      touch();
    },
    async updateSnap(id, patch) {
      const index = data.snaps.findIndex((item) => item.id === id);
      if (index < 0) return;
      data.snaps[index] = { ...data.snaps[index], ...patch, id };
      touch();
    },
    async getSnap(id) {
      const found = data.snaps.find((item) => item.id === id);
      return found ? structuredClone(found) : null;
    },
    async insertPeek(request) {
      (data.peeks ??= []).push(structuredClone(request));
      touch();
    },
    async updatePeek(id, patch) {
      const peeks = (data.peeks ??= []);
      const index = peeks.findIndex((item) => item.id === id);
      if (index < 0) return;
      peeks[index] = { ...peeks[index], ...patch, id };
      touch();
    },
    async getPeek(id) {
      const found = (data.peeks ?? []).find((item) => item.id === id);
      return found ? structuredClone(found) : null;
    },
    async claimWaitingPeek(deviceId, sinceIso) {
      const peeks = (data.peeks ??= []);
      const found = peeks
        .filter((peek) => peek.deviceId === deviceId && peek.status === "waiting" && Date.parse(peek.requestedAt) >= Date.parse(sinceIso))
        .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))[0];
      if (!found) return null;
      found.status = "describing";
      found.updatedAt = new Date().toISOString();
      touch();
      return structuredClone(found);
    },
    async latestPeek(deviceId) {
      const found = (data.peeks ?? [])
        .filter((peek) => peek.deviceId === deviceId)
        .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))[0];
      return found ? structuredClone(found) : null;
    },
    async getKv(key) {
      return extra(data).kv[key] ?? null;
    },
    async setKv(key, value) {
      extra(data).kv[key] = value;
      touch();
    },
    async insertSceneTrack(track) {
      const list = extra(data).sceneTracks;
      if (list.some((item) => item.id === track.id)) return "duplicate";
      list.push(structuredClone(track));
      touch();
      return "created";
    },
    async listSceneTracks(deviceId, sinceIso, untilIso) {
      const since = Date.parse(sinceIso);
      const until = untilIso ? Date.parse(untilIso) : Infinity;
      return extra(data).sceneTracks
        .filter((row) => row.deviceId === deviceId && Date.parse(row.startAt) >= since && Date.parse(row.startAt) < until)
        .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))
        .map((row) => structuredClone(row));
    },
    async deleteSceneTracks(ids) {
      const drop = new Set(ids);
      const list = extra(data).sceneTracks;
      const keep = list.filter((row) => !drop.has(row.id));
      const removed = list.length - keep.length;
      extra(data).sceneTracks = keep;
      if (removed) touch();
      return removed;
    },
    async deleteSceneTracksOlderThan(iso) {
      const list = extra(data).sceneTracks;
      const keep = list.filter((row) => Date.parse(row.startAt) >= Date.parse(iso));
      const removed = list.length - keep.length;
      extra(data).sceneTracks = keep;
      if (removed) touch();
      return removed;
    },
    async replaceSceneHour(deviceId, hourStartIso, rows) {
      const hour = Date.parse(hourStartIso);
      const bag = extra(data);
      bag.sceneHourly = bag.sceneHourly.filter((row) => !(row.deviceId === deviceId && Date.parse(row.hourStart) === hour));
      for (const row of rows) bag.sceneHourly.push(structuredClone(row));
      touch();
    },
    async listSceneHourly(deviceId, sinceIso) {
      return extra(data).sceneHourly
        .filter((row) => row.deviceId === deviceId && Date.parse(row.hourStart) >= Date.parse(sinceIso))
        .sort((a, b) => Date.parse(a.hourStart) - Date.parse(b.hourStart))
        .map((row) => structuredClone(row));
    },
    async deleteSceneHourlyOlderThan(iso) {
      const bag = extra(data);
      const keep = bag.sceneHourly.filter((row) => Date.parse(row.hourStart) >= Date.parse(iso));
      const removed = bag.sceneHourly.length - keep.length;
      bag.sceneHourly = keep;
      if (removed) touch();
      return removed;
    },
    async listPeeks(deviceId, limit = 10) {
      return (data.peeks ?? [])
        .filter((peek) => peek.deviceId === deviceId)
        .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))
        .slice(0, limit)
        .map((peek) => structuredClone(peek));
    },
    async listSnapsSince(deviceId, sinceIso) {
      return data.snaps
        .filter((snap) => snap.deviceId === deviceId && Date.parse(snap.requestedAt) >= Date.parse(sinceIso))
        .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))
        .map((snap) => structuredClone(snap));
    },
    async upsertTimelapse(frame) {
      const list = extra(data).timelapse;
      const index = list.findIndex((item) => item.localDate === frame.localDate);
      if (index >= 0) list[index] = structuredClone(frame);
      else list.push(structuredClone(frame));
      touch();
    },
    async listTimelapse(limit = 120) {
      return [...extra(data).timelapse].sort((a, b) => b.localDate.localeCompare(a.localDate)).slice(0, limit).map((f) => structuredClone(f));
    },
    async deleteTimelapseOlderThan(localDate) {
      const list = extra(data).timelapse;
      const removed = list.filter((item) => item.localDate < localDate);
      extra(data).timelapse = list.filter((item) => item.localDate >= localDate);
      if (removed.length) touch();
      return removed.map((f) => structuredClone(f));
    },
    async findSnapEventSince(deviceId, sinceIso) {
      const since = Date.parse(sinceIso) - 2_000;
      const found = data.events
        .filter((event) => event.deviceId === deviceId && event.kind === "snap" && Date.parse(event.occurredAt) >= since && event.snapshotKey)
        .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))[0];
      return found ? structuredClone(found) : null;
    },
    async deleteOlderThan(iso) {
      const cutoff = Date.parse(iso);
      const removed = data.events.filter((event) => Date.parse(event.occurredAt) < cutoff);
      const ids = new Set(removed.map((event) => event.id));
      data.events = data.events.filter((event) => !ids.has(event.id));
      data.alerts = data.alerts.filter((alert) => !ids.has(alert.eventId));
      const storiesBefore = data.stories.length;
      data.stories = data.stories.filter((story) => Date.parse(story.createdAt) >= cutoff);
      data.snaps = data.snaps.filter((snap) => Date.parse(snap.requestedAt) >= cutoff);
      if (removed.length || storiesBefore !== data.stories.length) touch();
      return { events: removed.map((event) => structuredClone(event)), stories: storiesBefore - data.stories.length };
    },
    async upsertScene(reading) {
      const scenes = (data.scenes ??= []);
      const at = scenes.findIndex((item) => item.eventId === reading.eventId);
      if (at >= 0) scenes[at] = structuredClone(reading);
      else scenes.push(structuredClone(reading));
      touch();
    },
    async listScenes(sinceIso, limit = 500) {
      const since = Date.parse(sinceIso);
      return (data.scenes ?? [])
        .filter((item) => Date.parse(item.observedAt) >= since)
        .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))
        .slice(0, limit)
        .map((item) => structuredClone(item));
    },
    async deleteScenesOlderThan(iso) {
      const cutoff = Date.parse(iso);
      const before = (data.scenes ?? []).length;
      data.scenes = (data.scenes ?? []).filter((item) => Date.parse(item.observedAt) >= cutoff);
      const removed = before - data.scenes.length;
      if (removed) touch();
      return removed;
    },
    async getMeta() {
      return { ...data.meta };
    },
    async setMeta(meta) {
      data.meta = { demo: meta.demo, sessionVersion: meta.sessionVersion || 1 };
      touch();
    },
    async bumpSessionVersion() {
      data.meta.sessionVersion += 1;
      touch();
      return data.meta.sessionVersion;
    },
    async getLoginAttempt(ip) {
      const found = data.loginAttempts.find((item) => item.ip === ip);
      return found ? { ...found } : null;
    },
    async saveLoginAttempt(attempt) {
      const index = data.loginAttempts.findIndex((item) => item.ip === attempt.ip);
      if (index >= 0) data.loginAttempts[index] = { ...attempt };
      else data.loginAttempts.push({ ...attempt });
      touch();
    },
    async clearLoginAttempt(ip) {
      data.loginAttempts = data.loginAttempts.filter((item) => item.ip !== ip);
      touch();
    },
    async deleteByScenario(scenario) {
      const removed = data.events.filter((event) => event.scenario === scenario);
      const ids = new Set(removed.map((event) => event.id));
      data.events = data.events.filter((event) => !ids.has(event.id));
      data.alerts = data.alerts.filter((alert) => !ids.has(alert.eventId));
      if (removed.length) touch();
      return removed.map((event) => structuredClone(event));
    },
  };
}

function normalizeStore(data: StoreData): StoreData {
  return {
    ...data,
    loginAttempts: data.loginAttempts ?? [],
    scenes: data.scenes ?? [],
    meta: {
      demo: Boolean(data.meta?.demo),
      sessionVersion: data.meta?.sessionVersion || 1,
    },
  };
}

function matches(event: MonitorEvent, filter: EventFilter): boolean {
  if (filter.deviceId && event.deviceId !== filter.deviceId) return false;
  if (filter.aiClass && event.aiClass !== filter.aiClass) return false;
  if (filter.source && event.source !== filter.source) return false;
  if (filter.kind && event.kind !== filter.kind) return false;
  if (filter.scenario && event.scenario !== filter.scenario) return false;
  if (filter.since && Date.parse(event.occurredAt) < Date.parse(filter.since)) return false;
  if (filter.until && Date.parse(event.occurredAt) > Date.parse(filter.until)) return false;
  return true;
}

function nearest(
  events: MonitorEvent[],
  input: { deviceId: string; at: string; windowMs: number; where: (event: MonitorEvent) => boolean },
): MonitorEvent | null {
  const at = Date.parse(input.at);
  let best: MonitorEvent | null = null;
  let bestDist = Infinity;
  for (const event of events) {
    if (event.deviceId !== input.deviceId || !input.where(event)) continue;
    const dist = Math.abs(Date.parse(event.occurredAt) - at);
    if (dist > input.windowMs || dist >= bestDist) continue;
    best = event;
    bestDist = dist;
  }
  return best ? structuredClone(best) : null;
}

export function newId(): string {
  return randomUUID();
}

export { DEFAULT_SETTINGS };
