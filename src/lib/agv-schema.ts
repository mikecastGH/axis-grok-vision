import type { Zone } from "@/lib/metadata-mode";
import { AGV_COUNTS_V1, AGV_TRACK_V1, FORBIDDEN_KEY, forbiddenContent, pointInPolygon } from "@/lib/tracks";
import type { SceneHourly, SceneTrack, SceneTrackClass } from "@/lib/types";

/**
 * Camera-agnostic scene schemas.
 *
 * The kit stores what an Axis camera sends, but everything that leaves the store (the export route, a future
 * live scene model or "digital twin") uses these two small shapes, so a different camera or an edge box can
 * produce or consume them without knowing anything about Axis topics.
 *
 *   agv.track.v1   one object that was seen: class, colors, where it moved (normalized 0-1), direction,
 *                  dwell time and zones.
 *   agv.counts.v1  counts and dwell per time bucket, class and zone.
 *
 * Text only. These shapes have no field for a plate, a face, an image or an identity, and
 * forbiddenContent() rejects any message that carries one anywhere in its tree.
 */
export { AGV_COUNTS_V1, AGV_TRACK_V1 };

export type AgvTrackV1 = {
  v: typeof AGV_TRACK_V1;
  device: string;
  track_id: string;
  cls: SceneTrackClass;
  cls_score: number | null;
  attrs: { colors?: string[]; upper?: string[]; lower?: string[]; carries_bag?: boolean };
  start: string;
  end: string;
  dwell_s: number;
  /** Normalized (0-1, origin top-left) feet point and box size, at most 8 samples. */
  path: { t: string; x: number; y: number; w: number; h: number }[];
  dir: { heading_deg: number | null; label: string; toward: boolean | null };
  zones: { id: string; enter: string; exit: string }[];
  speed: { min: number | null; max: number | null };
};

export type AgvCountsV1 = {
  v: typeof AGV_COUNTS_V1;
  device: string;
  bucket_start: string;
  bucket_s: number;
  zone: string;
  cls: SceneTrackClass;
  count: number;
  /** Line-crossing counts are not derived from tracks, so these are null unless a source provides them. */
  in: number | null;
  out: number | null;
  dwell_avg: number;
  dwell_max: number;
};

function round(n: number, d = 1): number {
  return Math.round(n * 10 ** d) / 10 ** d;
}

/** Convert one stored track to agv.track.v1. Zone enter/exit times come from the path when polygons are given. */
export function toAgvTrack(track: SceneTrack, zones: Zone[] = []): AgvTrackV1 {
  const zoneEntries = track.zones.map((id) => {
    const polygon = zones.find((z) => z.id === id)?.polygon;
    const inside = polygon ? track.path.filter((p) => pointInPolygon(p.x, p.y, polygon)) : [];
    return { id, enter: inside[0]?.t ?? track.startAt, exit: inside[inside.length - 1]?.t ?? track.endAt };
  });
  const out: AgvTrackV1 = {
    v: AGV_TRACK_V1,
    device: track.deviceId,
    track_id: track.id,
    cls: track.cls,
    cls_score: track.clsScore,
    attrs: {
      ...(track.attrs.colors ? { colors: track.attrs.colors } : {}),
      ...(track.attrs.upper ? { upper: track.attrs.upper } : {}),
      ...(track.attrs.lower ? { lower: track.attrs.lower } : {}),
      ...(track.attrs.carriesBag !== undefined ? { carries_bag: track.attrs.carriesBag } : {}),
    },
    start: track.startAt,
    end: track.endAt,
    dwell_s: track.dwellS,
    path: track.path.map((p) => ({ ...p })),
    dir: { heading_deg: track.headingDeg, label: track.direction, toward: track.direction === "toward the camera" ? true : track.direction === "away from the camera" ? false : null },
    zones: zoneEntries,
    speed: { min: track.speedMin, max: track.speedMax },
  };
  assertTextOnly(out);
  return out;
}

/** Convert hourly buckets to agv.counts.v1 (bucket_s = 3600). */
export function toAgvCounts(rows: SceneHourly[]): AgvCountsV1[] {
  return rows.map((row) => {
    const out: AgvCountsV1 = {
      v: AGV_COUNTS_V1,
      device: row.deviceId,
      bucket_start: row.hourStart,
      bucket_s: 3600,
      zone: row.zone,
      cls: row.cls,
      count: row.count,
      in: null,
      out: null,
      dwell_avg: row.count > 0 ? round(row.dwellSum / row.count) : 0,
      dwell_max: row.dwellMax,
    };
    assertTextOnly(out);
    return out;
  });
}

/** Defensive check on everything this module emits: no forbidden key anywhere. Throws if one slips in. */
export function assertTextOnly(value: unknown): void {
  const found = forbiddenContent(value);
  if (found) throw new Error(`Refusing to emit: ${found}`);
}

const CLS = new Set(["person", "vehicle", "bike"]);
const TIME = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));
const NUM = (v: unknown) => typeof v === "number" && Number.isFinite(v);

/** Validate an agv.track.v1 object (for authors of other cameras or edge boxes). Returns null when valid. */
export function validateAgvTrack(value: unknown): string | null {
  const forbidden = forbiddenContent(value);
  if (forbidden) return forbidden;
  if (!value || typeof value !== "object" || Array.isArray(value)) return "Expected an object.";
  const t = value as Record<string, unknown>;
  if (t.v !== AGV_TRACK_V1) return `v must be "${AGV_TRACK_V1}".`;
  if (typeof t.track_id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(t.track_id)) return "track_id must be 1-64 letters, digits or dashes.";
  if (typeof t.cls !== "string" || !CLS.has(t.cls)) return "cls must be person, vehicle or bike.";
  if (!TIME(t.start) || !TIME(t.end)) return "start and end must be ISO times.";
  if (!NUM(t.dwell_s) || (t.dwell_s as number) < 0) return "dwell_s must be a non-negative number.";
  if (!Array.isArray(t.path) || t.path.length > 64) return "path must be an array of at most 64 samples.";
  for (const p of t.path as unknown[]) {
    const s = p as Record<string, unknown> | null;
    if (!s || !TIME(s.t) || ![s.x, s.y, s.w, s.h].every((n) => NUM(n) && (n as number) >= 0 && (n as number) <= 1)) return "path samples need t (ISO) and x, y, w, h between 0 and 1.";
  }
  return null;
}

/** Names of the keys the kit refuses anywhere in a message (for docs and tests). */
export const BLOCKED_KEY_PATTERN = FORBIDDEN_KEY.source;
