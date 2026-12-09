import { readConfig } from "@/lib/config";
import { getRules, getZones, getRuleSnap, setRuleSnap, type SnapRule, type Zone } from "@/lib/metadata-mode";
import { publishSnapCommand } from "@/lib/snap";
import { newId } from "@/lib/store-memory";
import { isNightAt } from "@/lib/time";
import type { SceneHourly, SceneTrack, SceneTrackClass, Settings, Store } from "@/lib/types";

/**
 * Camera analytics metadata (AXIS Scene Metadata "object track", consolidated: one message per object).
 * Allow-list parser: only class, score, colors, carries_bag, times, speed and box positions are read.
 * Any image, plate, face, crop or identity field anywhere in the message rejects the whole message,
 * so nothing from it is stored.
 */

export const MAX_SCENE_BODY = 16_384;
export const SCENE_TRACK_KEEP_DAYS = 30;
export const SCENE_HOURLY_KEEP_DAYS = 400;
export const TEST_TRACK_PREFIX = "test-";
const MAX_AGE_MS = 6 * 60 * 60 * 1000;
const MAX_FUTURE_MS = 10 * 60 * 1000;
const MAX_PATH_IN = 64;
const PATH_OUT = 8;
const MAX_STRING = 256;
const RULE_SNAP_GAP_MS = 120_000;
const RULE_SNAP_WINDOW_MS = 60_000;

/** Camera-agnostic message schemas (see src/lib/agv-schema.ts). */
export const AGV_TRACK_V1 = "agv.track.v1";
export const AGV_COUNTS_V1 = "agv.counts.v1";

export const FORBIDDEN_KEY = /plate|licen[cs]e|image|face|crop|snapshot|thumbnail|portrait|identity|identif|biometric|^data$/i;

const CLASS_MAP: Record<string, SceneTrackClass> = {
  human: "person",
  car: "vehicle",
  truck: "vehicle",
  bus: "vehicle",
  vehicle: "vehicle",
  vehicleother: "vehicle",
  vehicle_other: "vehicle",
  bike: "bike",
};

const COLOR = /^[a-z]{3,12}$/;
const TRACK_ID = /^[A-Za-z0-9-]{1,64}$/;

export type ParsedScene =
  | { ok: true; deviceId: string; track: Omit<SceneTrack, "zones" | "ruleHits" | "receivedAt" | "deviceId"> }
  | { ok: false; status: 400; error: string; rejected?: boolean }
  | { ok: false; status: 200; ignored: string };

/** Walk the whole message. Returns a reason when a forbidden key or an encoded blob is present. */
export function forbiddenContent(value: unknown, depth = 0): string | null {
  if (depth > 8) return "Message is nested too deeply.";
  if (typeof value === "string") return value.length > MAX_STRING ? "Long encoded strings are not accepted." : null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = forbiddenContent(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEY.test(key)) return `Field "${key.slice(0, 40)}" is not accepted (no images, plates or faces).`;
      const found = forbiddenContent(item, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function unwrap(raw: unknown): { body: unknown; topic: string | null } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { body: raw, topic: null };
  const obj = raw as Record<string, unknown>;
  const topic = typeof obj.topic === "string" ? obj.topic : null;
  if ("payload" in obj) {
    let payload: unknown = obj.payload;
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload);
      } catch {
        payload = null;
      }
    }
    return { body: payload, topic };
  }
  return { body: obj, topic };
}

function topColors(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const colors = value
    .filter((c): c is { name: string; score?: number } => Boolean(c) && typeof c === "object" && typeof (c as { name?: unknown }).name === "string")
    .map((c) => ({ name: c.name.trim().toLowerCase(), score: typeof c.score === "number" ? c.score : 0 }))
    .filter((c) => COLOR.test(c.name) && c.score >= 0.15)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((c) => c.name);
  return colors.length ? colors : undefined;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

function cleanPath(value: unknown): SceneTrack["path"] {
  if (!Array.isArray(value)) return [];
  const points: SceneTrack["path"] = [];
  for (const item of value.slice(0, MAX_PATH_IN)) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    const box = p.bounding_box as Record<string, unknown> | undefined;
    const t = typeof p.timestamp === "string" ? Date.parse(p.timestamp) : NaN;
    if (!box || !Number.isFinite(t)) continue;
    const [top, left, right, bottom] = [box.top, box.left, box.right, box.bottom].map(Number);
    if (![top, left, right, bottom].every(Number.isFinite)) continue;
    const l = clamp01(Math.min(left, right));
    const r = clamp01(Math.max(left, right));
    const tp = clamp01(Math.min(top, bottom));
    const b = clamp01(Math.max(top, bottom));
    points.push({ t: new Date(t).toISOString(), x: round((l + r) / 2), y: round(b), w: round(r - l), h: round(b - tp) });
  }
  points.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  if (points.length <= PATH_OUT) return points;
  return Array.from({ length: PATH_OUT }, (_, i) => points[Math.floor((i * (points.length - 1)) / (PATH_OUT - 1))]);
}

/** Plain direction from the first and last feet point. y grows down the frame, so +y = toward the camera. */
export function directionOf(path: SceneTrack["path"], dwellS: number): { direction: string; headingDeg: number | null } {
  if (path.length < 2) return { direction: "unknown", headingDeg: null };
  const first = path[0];
  const last = path[path.length - 1];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  if (Math.hypot(dx, dy) < 0.05) return { direction: dwellS >= 30 ? "lingered" : "stayed put", headingDeg: null };
  const headingDeg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
  if (Math.abs(dx) >= Math.abs(dy)) return { direction: dx > 0 ? "left to right" : "right to left", headingDeg };
  return { direction: dy > 0 ? "toward the camera" : "away from the camera", headingDeg };
}

export function pointInPolygon(x: number, y: number, polygon: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  // Points on the right/bottom edge of a full-frame polygon count as inside.
  if (!inside && polygon.some(([px, py]) => px === x && py === y)) return true;
  return inside || onEdge(x, y, polygon);
}

function onEdge(x: number, y: number, polygon: [number, number][]): boolean {
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [x1, y1] = polygon[j];
    const [x2, y2] = polygon[i];
    const cross = (x - x1) * (y2 - y1) - (y - y1) * (x2 - x1);
    if (Math.abs(cross) > 1e-9) continue;
    if (x >= Math.min(x1, x2) - 1e-9 && x <= Math.max(x1, x2) + 1e-9 && y >= Math.min(y1, y2) - 1e-9 && y <= Math.max(y1, y2) + 1e-9) return true;
  }
  return false;
}

export function zonesFor(path: SceneTrack["path"], zones: Zone[]): string[] {
  if (!path.length) return [];
  return zones.filter((zone) => path.some((p) => pointInPolygon(p.x, p.y, zone.polygon))).map((zone) => zone.id);
}

export function parseSceneBody(raw: unknown, options: { fallbackDeviceId: string; now?: Date }): ParsedScene {
  const now = options.now ?? new Date();
  const { body, topic } = unwrap(raw);
  const wrapper = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>), payload: null } : null;
  const forbidden = forbiddenContent(body) ?? forbiddenContent(wrapper);
  if (forbidden) return { ok: false, status: 400, error: forbidden, rejected: true };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, status: 400, error: "Expected one object track as JSON." };
  const t = body as Record<string, unknown>;
  const fromTopic = topic?.match(/^axis\/([a-z0-9_-]{1,40})\/scene\//i)?.[1];
  const deviceId = fromTopic ?? options.fallbackDeviceId;
  if (t.v === AGV_TRACK_V1) return parseAgvTrack(t, deviceId, now);
  const id = typeof t.id === "string" ? t.id.trim() : "";
  if (!TRACK_ID.test(id)) return { ok: false, status: 400, error: "Track id is missing or invalid." };

  const classes = Array.isArray(t.classes) ? t.classes : [];
  let picked: Record<string, unknown> | null = null;
  let cls: SceneTrackClass | null = null;
  for (const item of classes) {
    if (!item || typeof item !== "object") continue;
    const type = String((item as Record<string, unknown>).type ?? "").toLowerCase();
    if (CLASS_MAP[type]) {
      picked = item as Record<string, unknown>;
      cls = CLASS_MAP[type];
      break;
    }
  }
  if (!picked || !cls) return { ok: false, status: 200, ignored: "No person, vehicle or bike class in this track." };

  const start = typeof t.start_time === "string" ? Date.parse(t.start_time) : NaN;
  const end = typeof t.end_time === "string" ? Date.parse(t.end_time) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { ok: false, status: 400, error: "start_time and end_time are required." };
  if (end > now.getTime() + MAX_FUTURE_MS || end < now.getTime() - MAX_AGE_MS) return { ok: false, status: 400, error: "Track time is outside the accepted window." };
  const duration = typeof t.duration === "number" && Number.isFinite(t.duration) ? t.duration : (end - start) / 1000;
  const dwellS = round(Math.min(900, Math.max(0, duration)), 1);
  const path = cleanPath(t.path);
  const { direction, headingDeg } = directionOf(path, dwellS);
  const speed = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? round(v, 2) : null);

  const attrs: SceneTrack["attrs"] = {};
  if (cls === "person") {
    const upper = topColors(picked.upper_clothing_colors);
    const lower = topColors(picked.lower_clothing_colors);
    if (upper) attrs.upper = upper;
    if (lower) attrs.lower = lower;
    if (typeof picked.carries_bag === "boolean") attrs.carriesBag = picked.carries_bag;
  } else {
    const colors = topColors(picked.colors);
    if (colors) attrs.colors = colors;
  }
  const score = typeof picked.score === "number" && picked.score >= 0 && picked.score <= 1 ? round(picked.score) : null;
  return {
    ok: true,
    deviceId,
    track: {
      id,
      cls,
      clsType: String(picked.type).toLowerCase().slice(0, 20),
      clsScore: score,
      attrs,
      startAt: new Date(Math.min(start, end)).toISOString(),
      endAt: new Date(Math.max(start, end)).toISOString(),
      dwellS,
      direction,
      headingDeg,
      path,
      speedMin: speed(t.minimum_speed),
      speedMax: speed(t.maximum_speed),
    },
  };
}

const AGV_CLASSES: SceneTrackClass[] = ["person", "vehicle", "bike"];

function agvColors(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((c): c is string => typeof c === "string" && COLOR.test(c.trim().toLowerCase())).map((c) => c.trim().toLowerCase()).slice(0, 2);
  return list.length ? list : undefined;
}

/**
 * Accept a track that is already in the camera-agnostic agv.track.v1 shape (from any camera or edge box).
 * Same allow-list approach as the Axis parser: only known fields are read, direction and zones are
 * recomputed here, and forbiddenContent() has already rejected plates, images, faces and identity fields.
 */
export function parseAgvTrack(t: Record<string, unknown>, deviceId: string, now: Date): ParsedScene {
  const id = typeof t.track_id === "string" ? t.track_id.trim() : "";
  if (!TRACK_ID.test(id)) return { ok: false, status: 400, error: "track_id is missing or invalid." };
  const cls = AGV_CLASSES.find((c) => c === t.cls);
  if (!cls) return { ok: false, status: 200, ignored: "No person, vehicle or bike class in this track." };
  const start = typeof t.start === "string" ? Date.parse(t.start) : NaN;
  const end = typeof t.end === "string" ? Date.parse(t.end) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { ok: false, status: 400, error: "start and end are required (ISO times)." };
  if (end > now.getTime() + MAX_FUTURE_MS || end < now.getTime() - MAX_AGE_MS) return { ok: false, status: 400, error: "Track time is outside the accepted window." };
  const dwell = typeof t.dwell_s === "number" && Number.isFinite(t.dwell_s) ? t.dwell_s : Math.abs(end - start) / 1000;
  const dwellS = round(Math.min(900, Math.max(0, dwell)), 1);
  const points: SceneTrack["path"] = [];
  for (const item of (Array.isArray(t.path) ? t.path : []).slice(0, MAX_PATH_IN)) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    const at = typeof p.t === "string" ? Date.parse(p.t) : NaN;
    const [x, y, w, h] = [p.x, p.y, p.w, p.h].map(Number);
    if (!Number.isFinite(at) || ![x, y, w, h].every(Number.isFinite)) continue;
    points.push({ t: new Date(at).toISOString(), x: round(clamp01(x)), y: round(clamp01(y)), w: round(clamp01(w)), h: round(clamp01(h)) });
  }
  points.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const path = points.length <= PATH_OUT ? points : Array.from({ length: PATH_OUT }, (_, i) => points[Math.floor((i * (points.length - 1)) / (PATH_OUT - 1))]);
  const { direction, headingDeg } = directionOf(path, dwellS);
  const attrsIn = t.attrs && typeof t.attrs === "object" ? (t.attrs as Record<string, unknown>) : {};
  const attrs: SceneTrack["attrs"] = {};
  if (cls === "person") {
    const upper = agvColors(attrsIn.upper);
    const lower = agvColors(attrsIn.lower);
    if (upper) attrs.upper = upper;
    if (lower) attrs.lower = lower;
    if (typeof attrsIn.carries_bag === "boolean") attrs.carriesBag = attrsIn.carries_bag;
  } else {
    const colors = agvColors(attrsIn.colors);
    if (colors) attrs.colors = colors;
  }
  const speedIn = t.speed && typeof t.speed === "object" ? (t.speed as Record<string, unknown>) : {};
  const speed = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? round(v, 2) : null);
  const score = typeof t.cls_score === "number" && t.cls_score >= 0 && t.cls_score <= 1 ? round(t.cls_score) : null;
  const device = typeof t.device === "string" && /^[a-z0-9_-]{1,40}$/i.test(t.device) ? t.device : deviceId;
  return {
    ok: true,
    deviceId: device,
    track: {
      id,
      cls,
      clsType: cls === "person" ? "human" : cls,
      clsScore: score,
      attrs,
      startAt: new Date(Math.min(start, end)).toISOString(),
      endAt: new Date(Math.max(start, end)).toISOString(),
      dwellS,
      direction,
      headingDeg,
      path,
      speedMin: speed(speedIn.min),
      speedMax: speed(speedIn.max),
    },
  };
}

export function hourStart(iso: string): string {
  const d = new Date(iso);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

export function bucketRows(deviceId: string, hourIso: string, tracks: SceneTrack[]): SceneHourly[] {
  const map = new Map<string, SceneHourly>();
  for (const track of tracks) {
    for (const zone of ["all", ...track.zones]) {
      const key = `${track.cls}|${zone}`;
      const row = map.get(key) ?? { deviceId, hourStart: hourIso, cls: track.cls, zone, count: 0, dwellSum: 0, dwellMax: 0 };
      row.count += 1;
      row.dwellSum = round(row.dwellSum + track.dwellS, 1);
      row.dwellMax = Math.max(row.dwellMax, track.dwellS);
      map.set(key, row);
    }
  }
  return [...map.values()];
}

export async function rebuildHour(store: Store, deviceId: string, hourIso: string): Promise<void> {
  const until = new Date(Date.parse(hourIso) + 3_600_000).toISOString();
  const tracks = await store.listSceneTracks(deviceId, hourIso, until);
  await store.replaceSceneHour(deviceId, hourIso, bucketRows(deviceId, hourIso, tracks));
}

export function ruleMatches(rule: SnapRule, track: Pick<SceneTrack, "cls" | "zones" | "dwellS" | "startAt">, settings: Pick<Settings, "away" | "nightStart" | "nightEnd" | "timezone">): boolean {
  if (!rule.enabled) return false;
  if (rule.cls !== "any" && rule.cls !== track.cls) return false;
  if (rule.zone !== "any" && !track.zones.includes(rule.zone)) return false;
  if (track.dwellS < rule.minDwellS) return false;
  if (rule.when === "night" && !(settings.away || isNightAt(new Date(track.startAt), settings.nightStart, settings.nightEnd, settings.timezone))) return false;
  return true;
}

const COLOR_WORD = (list?: string[]) => (list && list.length ? list.join("/") : "");

/** Short text for one track: describes, never identifies. */
export function describeTrack(track: Pick<SceneTrack, "cls" | "clsType" | "attrs" | "direction" | "dwellS" | "zones">, zoneNames: Record<string, string> = {}): string {
  const parts: string[] = [];
  if (track.cls === "person") {
    const bits = [track.attrs.upper ? `${COLOR_WORD(track.attrs.upper)} top` : "", track.attrs.lower ? `${COLOR_WORD(track.attrs.lower)} bottoms` : ""].filter(Boolean);
    parts.push(bits.length ? `person, ${bits.join(", ")}` : "person");
    if (track.attrs.carriesBag) parts.push("carrying a bag");
  } else {
    const kind = track.cls === "bike" ? "bike" : track.clsType && track.clsType !== "vehicle" && track.clsType !== "vehicleother" ? track.clsType : "vehicle";
    parts.push(track.attrs.colors ? `${COLOR_WORD(track.attrs.colors)} ${kind}` : kind);
  }
  if (track.direction && track.direction !== "unknown") parts.push(track.direction);
  parts.push(`${Math.round(track.dwellS)} s`);
  const zones = track.zones.map((z) => zoneNames[z] ?? z);
  if (zones.length) parts.push(`in ${zones.join(", ")}`);
  return parts.join(" · ");
}

export type SaveResult = { status: "created" | "duplicate"; id: string; ruleHits: string[]; snap: "requested" | "skipped" | "failed" | null };

/** Store one parsed track, refresh its hourly bucket, and run the snapshot rules. */
export async function saveSceneTrack(
  store: Store,
  parsed: Extract<ParsedScene, { ok: true }>,
  options: { now?: Date; fetchImpl?: typeof fetch } = {},
): Promise<SaveResult> {
  const now = options.now ?? new Date();
  const [zones, rules, settings] = await Promise.all([getZones(store), getRules(store), store.getSettings()]);
  const track: SceneTrack = { ...parsed.track, deviceId: parsed.deviceId, zones: zonesFor(parsed.track.path, zones), ruleHits: [], receivedAt: now.toISOString() };
  const hits = rules.filter((rule) => ruleMatches(rule, track, settings));
  track.ruleHits = hits.map((rule) => rule.id);
  const inserted = await store.insertSceneTrack(track);
  if (inserted === "duplicate") return { status: "duplicate", id: track.id, ruleHits: [], snap: null };
  await rebuildHour(store, track.deviceId, hourStart(track.startAt));
  let snap: SaveResult["snap"] = null;
  const snapRule = hits.find((rule) => rule.allowSnap);
  if (snapRule && !track.id.startsWith(TEST_TRACK_PREFIX)) {
    const zoneNames = Object.fromEntries(zones.map((z) => [z.id, z.name]));
    snap = await requestRuleSnap(store, snapRule, track, describeTrack(track, zoneNames), now, options.fetchImpl);
  } else if (snapRule) {
    snap = "skipped";
  }
  return { status: "created", id: track.id, ruleHits: track.ruleHits, snap };
}

async function requestRuleSnap(store: Store, rule: SnapRule, track: SceneTrack, text: string, now: Date, fetchImpl?: typeof fetch): Promise<"requested" | "skipped" | "failed"> {
  const last = await getRuleSnap(store);
  if (last && now.getTime() - (Date.parse(last.until) - RULE_SNAP_WINDOW_MS) < RULE_SNAP_GAP_MS) return "skipped";
  const config = readConfig();
  const id = newId();
  const at = now.toISOString();
  await store.insertSnap({ id, deviceId: track.deviceId, topic: `axis/${track.deviceId}/cmd/snap`, requestedAt: at, status: "pending", emqxMessageId: null, eventId: null, detail: `rule:${rule.id}` });
  await setRuleSnap(store, { snapId: id, ruleId: rule.id, ruleName: rule.name, trackId: track.id, text, until: new Date(now.getTime() + RULE_SNAP_WINDOW_MS).toISOString() });
  const published = await publishSnapCommand(config, id, at, fetchImpl);
  await store.updateSnap(id, { status: published.status === "published" ? "published" : published.status, emqxMessageId: published.messageId, detail: `rule:${rule.id} ${published.detail}`.slice(0, 200) });
  return published.status === "published" ? "requested" : "failed";
}

/** Remove synthetic tracks (id starts with "test-") and rebuild their hourly buckets. */
export async function purgeTestTracks(store: Store, deviceId: string, now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - SCENE_TRACK_KEEP_DAYS * 24 * 3_600_000).toISOString();
  const tracks = (await store.listSceneTracks(deviceId, since)).filter((t) => t.id.startsWith(TEST_TRACK_PREFIX));
  if (!tracks.length) return 0;
  const removed = await store.deleteSceneTracks(tracks.map((t) => t.id));
  for (const hour of new Set(tracks.map((t) => hourStart(t.startAt)))) await rebuildHour(store, deviceId, hour);
  return removed;
}

const EVENT_CLASS: Record<string, SceneTrackClass[]> = {
  human: ["person"],
  person: ["person"],
  vehicle: ["vehicle", "bike"],
  car: ["vehicle"],
  truck: ["vehicle"],
  bus: ["vehicle"],
  bike: ["bike"],
};

/**
 * Richer timeline: tag each camera event with the object track(s) that overlap it in time
 * (track start - 10 s to track end + 10 s) and match its class. Events with no track are unchanged.
 */
export function attachTrackTags<T extends { occurredAt: string; objectClass: string | null; aiClass: string | null; source: string; tags?: string | null }>(
  events: T[],
  tracks: SceneTrack[],
  zoneNames: Record<string, string> = {},
): T[] {
  if (!tracks.length) return events;
  return events.map((event) => {
    if (event.source !== "aoa" && event.source !== "snap" && event.source !== "periodic" && event.source !== "snapshot") return event;
    const at = Date.parse(event.occurredAt);
    const wanted = EVENT_CLASS[(event.objectClass ?? event.aiClass ?? "").toLowerCase()] ?? null;
    const matches = tracks.filter((t) => at >= Date.parse(t.startAt) - 10_000 && at <= Date.parse(t.endAt) + 10_000 && (!wanted || wanted.includes(t.cls)));
    if (!matches.length) return event;
    const best = [...matches].sort((a, b) => b.dwellS - a.dwellS).slice(0, 2);
    const extra = matches.length > 2 ? ` (+${matches.length - 2} more)` : "";
    return { ...event, tags: best.map((t) => describeTrack(t, zoneNames)).join("; ") + extra };
  });
}

/** Tracks from the last few days, for tagging timeline events. */
export function recentSceneTracks(store: Store, deviceId: string, days = 3, now = new Date()): Promise<SceneTrack[]> {
  return store.listSceneTracks(deviceId, new Date(now.getTime() - days * 86_400_000).toISOString());
}
