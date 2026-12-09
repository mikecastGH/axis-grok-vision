/**
 * Synthetic AXIS Scene Metadata object tracks (the camera's analytics metadata), for tests and the simulator.
 *
 *   npx tsx scripts/simulate-scene.ts                  # print one filtered track (what the on-camera jq sends)
 *   npx tsx scripts/simulate-scene.ts --raw            # print one raw track (with image + plate: must be rejected)
 *   npx tsx scripts/simulate-scene.ts --agv            # print one track in the camera-agnostic agv.track.v1 shape
 *   BASE_URL=http://127.0.0.1:3000 INGEST_SECRET=... npx tsx scripts/simulate-scene.ts --post 5
 *   (or run: npx tsx scripts/simulate.ts --tracks 5)
 *
 * Needs METADATA_MODE=on on the server. Posted tracks use ids starting with "test-" so
 * POST /api/events/purge-test removes them. The secret is read from INGEST_SECRET (or a file named by
 * INGEST_SECRET_FILE) and is never printed.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

type Kind = "person" | "car" | "truck" | "bike";

export function rawTrack(kind: Kind, end = new Date(), seconds = 12, idPrefix = "test-"): Record<string, unknown> {
  const start = new Date(end.getTime() - seconds * 1000);
  const samples = Math.max(2, Math.round(seconds * 10));
  const path = Array.from({ length: samples }, (_, i) => {
    const f = i / (samples - 1);
    const left = 0.1 + 0.6 * f;
    const top = 0.4 + 0.1 * f;
    return { bounding_box: { left: +left.toFixed(4), right: +(left + 0.1).toFixed(4), top: +top.toFixed(4), bottom: +(top + 0.25).toFixed(4) }, timestamp: new Date(start.getTime() + f * seconds * 1000).toISOString() };
  });
  const type = kind === "person" ? "Human" : kind === "car" ? "Car" : kind === "truck" ? "Truck" : "Bike";
  const cls: Record<string, unknown> = { type, score: 0.82 };
  if (kind === "person") {
    cls.upper_clothing_colors = [{ name: "black", score: 0.47 }, { name: "gray", score: 0.22 }];
    cls.lower_clothing_colors = [{ name: "beige", score: 0.39 }];
    cls.carries_bag = true;
  } else if (kind !== "bike") {
    cls.colors = [{ name: "red", score: 0.71 }];
    cls.license_plate = { plate_number: "ABC1234", country_code: "US" };
    cls.license_plate_id = randomUUID();
  }
  const classes: Record<string, unknown>[] = [cls];
  if (kind === "car" || kind === "truck") classes.push({ type: "LicensePlate", score: 0.9, plate_number: "ABC1234", vehicle_id: "v1" });
  return {
    id: `${idPrefix}${randomUUID()}`,
    channel_id: 1,
    start_time: start.toISOString(),
    end_time: end.toISOString(),
    duration: seconds,
    minimum_speed: 0.4,
    maximum_speed: 1.6,
    classes,
    image: { id: randomUUID(), timestamp: end.toISOString(), crop_box: { top: 0.4, left: 0.1, right: 0.2, bottom: 0.65 }, data: "/9j/4AAQSkZJRgABAQ" + "A".repeat(400) },
    parts: [{ object_track_id: randomUUID() }],
    path,
  };
}

/** Same allow-list as camera/metadata-transform.jq, in TypeScript, for tests and the simulator. */
export function cameraFilter(raw: Record<string, unknown>): Record<string, unknown> | null {
  const drop = new Set(["LicensePlate", "Head", "Face"]);
  const classes = ((raw.classes as Record<string, unknown>[]) ?? [])
    .filter((c) => !drop.has(String(c.type)))
    .map((c) => Object.fromEntries(["type", "score", "colors", "upper_clothing_colors", "lower_clothing_colors", "carries_bag"].filter((k) => c[k] !== undefined && c[k] !== null).map((k) => [k, c[k]])));
  if (!classes.length) return null;
  const p = (raw.path as unknown[]) ?? [];
  const n = p.length;
  const path = n <= 8 ? p : Array.from({ length: 8 }, (_, i) => p[Math.floor((i * (n - 1)) / 7)]);
  const { id, channel_id, start_time, end_time, duration, minimum_speed, maximum_speed } = raw;
  return { id, channel_id, start_time, end_time, duration, minimum_speed, maximum_speed, classes, path_count: n, path };
}

/** The same track in the camera-agnostic agv.track.v1 shape (what another camera or an edge box could send). */
export function agvTrack(kind: Kind, end = new Date(), seconds = 12, idPrefix = "test-"): Record<string, unknown> {
  const raw = rawTrack(kind, end, seconds, idPrefix);
  const path = (raw.path as { bounding_box: { left: number; right: number; top: number; bottom: number }; timestamp: string }[]).map((p) => ({
    t: p.timestamp,
    x: +((p.bounding_box.left + p.bounding_box.right) / 2).toFixed(3),
    y: +p.bounding_box.bottom.toFixed(3),
    w: +(p.bounding_box.right - p.bounding_box.left).toFixed(3),
    h: +(p.bounding_box.bottom - p.bounding_box.top).toFixed(3),
  }));
  const step = Math.max(1, Math.floor((path.length - 1) / 7));
  return {
    v: "agv.track.v1",
    device: "front-cam",
    track_id: raw.id,
    cls: kind === "person" ? "person" : kind === "bike" ? "bike" : "vehicle",
    cls_score: 0.82,
    attrs: kind === "person" ? { upper: ["black", "gray"], lower: ["beige"], carries_bag: true } : kind === "bike" ? {} : { colors: ["red"] },
    start: raw.start_time,
    end: raw.end_time,
    dwell_s: seconds,
    path: path.filter((_, i) => i % step === 0 || i === path.length - 1).slice(0, 8),
    speed: { min: 0.4, max: 1.6 },
  };
}

/** POST synthetic tracks to the app's scene route. Returns the HTTP statuses. */
export async function postTracks(count: number, options: { raw?: boolean; agv?: boolean } = {}): Promise<number[]> {
  const kinds: Kind[] = ["person", "car", "truck", "bike"];
  const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";
  const url = process.env.SCENE_URL ?? `${base}/api/ingest/scene`;
  const secretFile = process.env.INGEST_SECRET_FILE;
  const secret = secretFile ? readFileSync(secretFile, "utf8").trim() : process.env.INGEST_SECRET ?? "";
  const device = process.env.CAMERA_DEVICE_ID ?? "front-cam";
  const statuses: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const kind = kinds[i % kinds.length];
    const end = new Date(Date.now() - i * 60_000);
    const seconds = 5 + i * 7;
    const body = options.raw
      ? rawTrack(kind, end, seconds)
      : options.agv
        ? { topic: `axis/${device}/scene/track`, payload: agvTrack(kind, end, seconds) }
        : { topic: `axis/${device}/scene/track`, payload: cameraFilter(rawTrack(kind, end, seconds)) };
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-ingest-secret": secret }, body: JSON.stringify(body) });
    statuses.push(response.status);
    console.log(response.status, (await response.text()).slice(0, 200));
  }
  return statuses;
}

async function main() {
  const args = process.argv.slice(2);
  const postIndex = args.indexOf("--post");
  if (postIndex >= 0) {
    await postTracks(Math.max(1, Math.min(50, Number(args[postIndex + 1] ?? 3))), { raw: args.includes("--raw"), agv: args.includes("--agv") });
    return;
  }
  if (args.includes("--agv")) {
    console.log(JSON.stringify(agvTrack("person"), null, 1));
    return;
  }
  const track = rawTrack("car");
  console.log(JSON.stringify(args.includes("--raw") ? track : cameraFilter(track), null, 1));
}

if (process.argv[1]?.endsWith("simulate-scene.ts")) void main();
