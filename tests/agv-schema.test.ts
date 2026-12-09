import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { POST as sceneRoute } from "../src/app/api/ingest/scene/route.ts";
import { GET as activityRoute } from "../src/app/api/activity/route.ts";
import { GET as exportRoute } from "../src/app/api/activity/export/route.ts";
import { PATCH as settingsRoute } from "../src/app/api/activity/settings/route.ts";
import { POST as snapshotRoute } from "../src/app/api/ingest/snapshot/route.ts";
import { signSession, sessionCookieName } from "../src/lib/auth.ts";
import { getStore } from "../src/lib/store.ts";
import { createMemoryStore } from "../src/lib/store-memory.ts";
import * as schema from "../src/lib/agv-schema.ts";
import * as mode from "../src/lib/metadata-mode.ts";
import * as tracks from "../src/lib/tracks.ts";
import { agvTrack, cameraFilter, rawTrack } from "../scripts/simulate-scene.ts";

const dir = mkdtempSync(join(tmpdir(), "agv-schema-"));
process.env.STORE_PATH = join(dir, "store.json");
process.env.MEDIA_DIR = join(dir, "media");
process.env.CAMERA_DEVICE_ID = "front-cam";
process.env.INLINE_TASKS = "1";
process.env.AI_DISABLED = "1";
process.env.INGEST_SECRET = "test-ingest-secret";
process.env.SNAPSHOT_SECRET = "test-snap-secret";
process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef";
delete process.env.METADATA_MODE;
delete process.env.DATABASE_URL;
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;

const FORBIDDEN_TEXT = /ABC1234|plate|licen|image|crop|\/9j\/|face|identity|biometric/i;
const post = (body: unknown) =>
  sceneRoute(new Request("https://camera.example.com/api/ingest/scene", { method: "POST", headers: { "content-type": "application/json", "x-ingest-secret": "test-ingest-secret" }, body: JSON.stringify(body) }));

async function owner(path: string, method = "GET", body?: unknown): Promise<Request> {
  const meta = await (await getStore()).getMeta();
  const cookie = `${sessionCookieName()}=${signSession(process.env.SESSION_SECRET as string, meta.sessionVersion)}`;
  return new Request(`https://camera.example.com${path}`, { method, headers: { "content-type": "application/json", cookie, origin: "https://camera.example.com" }, body: body === undefined ? undefined : JSON.stringify(body) });
}

describe("METADATA_MODE is off by default", () => {
  it("answers 404 on every metadata route and stores nothing", async () => {
    assert.equal(mode.metadataEnabled(), false);
    const res = await post({ topic: "axis/front-cam/scene/track", payload: cameraFilter(rawTrack("person")) });
    assert.equal(res.status, 404);
    assert.equal((await activityRoute(await owner("/api/activity"))).status, 404);
    assert.equal((await exportRoute(await owner("/api/activity/export"))).status, 404);
    assert.equal((await settingsRoute(await owner("/api/activity/settings", "PATCH", { mode: "metadata_only" }))).status, 404);
    const store = await getStore();
    assert.equal((await store.listSceneTracks("front-cam", "2000-01-01T00:00:00.000Z")).length, 0);
  });

  it("ignores a stored metadata-only setting and cannot switch it on", async () => {
    const store = await getStore();
    await store.setKv(mode.KV_PRIVACY, "metadata_only");
    assert.equal(await mode.getPrivacyMode(store), "normal");
    assert.equal(await mode.metadataOnly(store), false);
    await assert.rejects(() => mode.setPrivacyMode(store, "metadata_only"));
    // Images keep flowing exactly as before the feature existed.
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1), Buffer.from([0xff, 0xd9])]);
    const up = await snapshotRoute(new Request("https://camera.example.com/api/ingest/snapshot?kind=periodic&device=front-cam", { method: "POST", headers: { "x-ingest-secret": "test-snap-secret", "content-type": "image/jpeg" }, body: jpeg }));
    assert.equal(up.status, 200);
    assert.notEqual(((await up.json()) as { dropped?: string }).dropped, "metadata_only");
    await store.setKv(mode.KV_PRIVACY, "");
  });

  it("recognizes the accepted spellings", () => {
    for (const v of ["on", "ON", "1", "true", "yes"]) assert.equal(mode.metadataEnabled({ METADATA_MODE: v } as NodeJS.ProcessEnv), true, v);
    for (const v of ["", "off", "0", "false", "no", "maybe", undefined]) assert.equal(mode.metadataEnabled({ METADATA_MODE: v } as NodeJS.ProcessEnv), false, String(v));
  });
});

describe("blocked fields never reach storage (METADATA_MODE=on)", () => {
  const blocked: [string, unknown][] = [
    ["plate_number", { license_plate: { plate_number: "ABC1234" } }],
    ["license_plate_id", { license_plate_id: "ABC1234" }],
    ["licence spelling", { licence: "ABC1234" }],
    ["image", { image: { data: "/9j/AAAA" } }],
    ["thumbnail", { thumbnail: "x" }],
    ["crop box", { crop_box: { top: 0, left: 0, right: 1, bottom: 1 } }],
    ["face", { face: { visible: true } }],
    ["face id", { faceId: "f1" }],
    ["head crop", { head_crop: "x" }],
    ["identity", { identity: "someone" }],
    ["identified", { identified_as: "someone" }],
    ["biometric", { biometric: {} }],
    ["snapshot", { snapshot: "x" }],
    ["data blob", { data: "x" }],
    ["portrait", { portrait: "x" }],
  ];

  it("rejects each blocked field at the top level and nested, in both schemas", async () => {
    process.env.METADATA_MODE = "on";
    const store = await getStore();
    assert.equal((await post({ topic: "axis/front-cam/scene/track", payload: cameraFilter(rawTrack("car")) })).status, 200);
    const before = (await store.listSceneTracks("front-cam", "2000-01-01T00:00:00.000Z")).length;
    assert.equal(before, 1);
    for (const [name, extra] of blocked) {
      const axis = { ...(cameraFilter(rawTrack("person")) as object), ...(extra as object) };
      const agv = { ...agvTrack("person"), ...(extra as object) };
      const nestedAxis = { ...(cameraFilter(rawTrack("person")) as object), classes: [{ type: "Human", score: 0.8, ...(extra as object) }] };
      const nestedAgv = { ...agvTrack("person"), attrs: { upper: ["black"], ...(extra as object) } };
      for (const payload of [axis, agv, nestedAxis, nestedAgv]) {
        const res = await post({ topic: "axis/front-cam/scene/track", payload });
        assert.equal(res.status, 400, `${name} should be rejected`);
      }
      assert.ok(schema.validateAgvTrack({ ...agvTrack("person"), ...(extra as object) }), `${name} fails validateAgvTrack`);
    }
    assert.equal((await store.listSceneTracks("front-cam", "2000-01-01T00:00:00.000Z")).length, before, "nothing was stored");
    // Scan what the store keeps for metadata: tracks, hourly buckets and settings (not the unrelated frame events).
    const saved = JSON.parse(readFileSync(process.env.STORE_PATH as string, "utf8")) as Record<string, unknown> & { kv?: Record<string, string> };
    const kv = { ...(saved.kv ?? {}) };
    delete kv["activity:rejects"];
    assert.equal(((saved.sceneTracks as unknown[]) ?? []).length, 1, "the scan covers a real stored track");
    assert.equal(FORBIDDEN_TEXT.test(JSON.stringify({ tracks: saved.sceneTracks ?? [], hourly: saved.sceneHourly ?? [], kv })), false);
  });

  it("the memory and file stores keep text tracks and nothing else", async () => {
    process.env.METADATA_MODE = "on";
    const store = createMemoryStore();
    const parsed = tracks.parseSceneBody(cameraFilter(rawTrack("car"))!, { fallbackDeviceId: "front-cam" });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const saved = await tracks.saveSceneTrack(store, parsed);
    assert.equal(saved.status, "created");
    const [row] = await store.listSceneTracks("front-cam", "2000-01-01T00:00:00.000Z");
    assert.deepEqual(Object.keys(row).sort(), ["attrs", "clsScore", "clsType", "cls", "deviceId", "direction", "dwellS", "endAt", "headingDeg", "id", "path", "receivedAt", "ruleHits", "speedMax", "speedMin", "startAt", "zones"].sort());
    assert.equal(FORBIDDEN_TEXT.test(JSON.stringify(row)), false);
  });
});

describe("agv.track.v1 and agv.counts.v1", () => {
  it("accepts a camera-agnostic track, stores it, and exports it unchanged in shape", async () => {
    process.env.METADATA_MODE = "on";
    const input = agvTrack("person", new Date(), 20);
    assert.equal(schema.validateAgvTrack(input), null);
    const res = await post({ topic: "axis/front-cam/scene/track", payload: input });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { stored: boolean }).stored, true);
    const exp = await exportRoute(await owner("/api/activity/export?schema=track&hours=2"));
    assert.equal(exp.status, 200);
    const body = (await exp.json()) as { schema: string; items: schema.AgvTrackV1[] };
    assert.equal(body.schema, "agv.track.v1");
    const item = body.items.find((t) => t.track_id === input.track_id);
    assert.ok(item);
    assert.equal(item.v, "agv.track.v1");
    assert.equal(item.cls, "person");
    assert.deepEqual(item.attrs, { upper: ["black", "gray"], lower: ["beige"], carries_bag: true });
    assert.equal(item.dir.label, "left to right");
    assert.equal(item.dir.toward, null);
    assert.deepEqual(item.zones.map((z) => z.id), ["yard"]);
    assert.ok(item.zones[0].enter <= item.zones[0].exit);
    assert.ok(item.path.length >= 2 && item.path.length <= 8);
    assert.equal(schema.validateAgvTrack(item), null);
    assert.equal(FORBIDDEN_TEXT.test(JSON.stringify(body)), false);
    // The same id twice is a duplicate, not a second row.
    const again = await post({ topic: "axis/front-cam/scene/track", payload: input });
    assert.equal(((await again.json()) as { duplicate: boolean }).duplicate, true);
  });

  it("an Axis track and the same track sent as agv.track.v1 produce the same stored class, direction and zone", async () => {
    process.env.METADATA_MODE = "on";
    const end = new Date();
    const axis = tracks.parseSceneBody(cameraFilter(rawTrack("car", end, 15, "x-"))!, { fallbackDeviceId: "front-cam" });
    const agv = tracks.parseSceneBody(agvTrack("car", end, 15, "y-"), { fallbackDeviceId: "front-cam" });
    assert.equal(axis.ok && agv.ok, true);
    if (!axis.ok || !agv.ok) return;
    assert.equal(agv.track.cls, axis.track.cls);
    assert.equal(agv.track.direction, axis.track.direction);
    assert.deepEqual(agv.track.attrs, axis.track.attrs);
  });

  it("exports hourly counts as agv.counts.v1 with no line-crossing numbers invented", async () => {
    process.env.METADATA_MODE = "on";
    const exp = await exportRoute(await owner("/api/activity/export?schema=counts&hours=2"));
    const body = (await exp.json()) as { schema: string; items: schema.AgvCountsV1[] };
    assert.equal(body.schema, "agv.counts.v1");
    assert.ok(body.items.length > 0);
    for (const row of body.items) {
      assert.equal(row.v, "agv.counts.v1");
      assert.equal(row.bucket_s, 3600);
      assert.equal(row.in, null);
      assert.equal(row.out, null);
      assert.ok(row.count >= 1 && row.dwell_max >= row.dwell_avg);
    }
    assert.ok(body.items.some((r) => r.zone === "all" && r.cls === "person"));
  });

  it("refuses to emit a message that carries a blocked field", () => {
    assert.throws(() => schema.assertTextOnly({ track_id: "a", license_plate: "X" }));
    assert.throws(() => schema.assertTextOnly({ nested: [{ face_crop: "x" }] }));
    assert.equal(schema.validateAgvTrack({ v: "agv.track.v1" }) !== null, true);
    assert.equal(schema.validateAgvTrack({ ...agvTrack("bike"), cls: "dog" }) !== null, true);
  });
});
