import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { POST as sceneRoute } from "../src/app/api/ingest/scene/route.ts";
import { POST as snapshotRoute } from "../src/app/api/ingest/snapshot/route.ts";
import { POST as snapRoute } from "../src/app/api/snap/route.ts";
import { POST as peekRoute } from "../src/app/api/peek/route.ts";
import { POST as describeRoute } from "../src/app/api/describe/route.ts";
import { getStore } from "../src/lib/store.ts";
import { signSession, sessionCookieName } from "../src/lib/auth.ts";
import { createMemoryStore } from "../src/lib/store-memory.ts";
import * as tracks from "../src/lib/tracks.ts";
import * as mode from "../src/lib/metadata-mode.ts";
import * as activity from "../src/lib/activity.ts";
import { cameraFilter, rawTrack } from "../scripts/simulate-scene.ts";
import { captionAndFinalize } from "../src/lib/pipeline.ts";

const dir = mkdtempSync(join(tmpdir(), "agv-tracks-"));
const mediaDir = join(dir, "media");
process.env.STORE_PATH = join(dir, "store.json");
process.env.MEDIA_DIR = mediaDir;
process.env.CAMERA_DEVICE_ID = "front-cam";
process.env.INLINE_TASKS = "1";
process.env.METADATA_MODE = "on";
process.env.EMQX_API_BASE = "https://broker.example.com:8443/api/v5";
process.env.AI_DISABLED = "1";
process.env.TIMEZONE = "America/New_York";
process.env.INGEST_SECRET = "test-ingest-secret";
process.env.SNAPSHOT_SECRET = "test-snap-secret";
process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef";
delete process.env.DATABASE_URL;
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;


const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1), Buffer.from([0xff, 0xd9])]);
const FORBIDDEN_TEXT = /ABC1234|plate|licen|image|crop|\/9j\/|face/i;

const scene = (body: unknown, secret = "test-ingest-secret") =>
  sceneRoute(new Request("https://camera.example.com/api/ingest/scene", { method: "POST", headers: { "content-type": "application/json", "x-ingest-secret": secret }, body: JSON.stringify(body) }));

async function ownerRequest(path: string, body: unknown = {}): Promise<Request> {
  const meta = await (await getStore()).getMeta();
  const cookie = `${sessionCookieName()}=${signSession(process.env.SESSION_SECRET as string, meta.sessionVersion)}`;
  return new Request(`https://camera.example.com${path}`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
}

describe("scene tracks: allow-list parser", () => {
  it("accepts a filtered track and derives direction, dwell and the default Yard zone", async () => {
    const filtered = cameraFilter(rawTrack("person", new Date(), 20))!;
    const parsed = tracks.parseSceneBody(filtered, { fallbackDeviceId: "front-cam" });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.track.cls, "person");
    assert.equal(parsed.track.direction, "left to right");
    assert.equal(parsed.track.dwellS, 20);
    assert.deepEqual(parsed.track.attrs, { upper: ["black", "gray"], lower: ["beige"], carriesBag: true });
    assert.ok(parsed.track.path.length <= 8);
    assert.deepEqual(tracks.zonesFor(parsed.track.path, mode.DEFAULT_ZONES), ["yard"]);
    const store = createMemoryStore();
    assert.deepEqual(await mode.getZones(store), mode.DEFAULT_ZONES);
  });

  it("rejects raw tracks carrying images, plates or faces, at any depth", () => {
    const raw = rawTrack("car");
    const parsed = tracks.parseSceneBody(raw, { fallbackDeviceId: "front-cam" });
    assert.equal(parsed.ok, false);
    assert.equal(!parsed.ok && parsed.status, 400);
    const plateOnly = cameraFilter({ ...raw, image: undefined });
    assert.equal(JSON.stringify(plateOnly).match(/plate|ABC1234/i), null);
    const face = tracks.parseSceneBody({ ...cameraFilter(rawTrack("person"))!, classes: [{ type: "Human", score: 0.5, face_visible: true }] }, { fallbackDeviceId: "front-cam" });
    assert.equal(face.ok, false);
    const nested = tracks.parseSceneBody({ topic: "axis/front-cam/scene/track", payload: { ...cameraFilter(rawTrack("car"))!, extra: { deep: { licence_plate: "X" } } } }, { fallbackDeviceId: "front-cam" });
    assert.equal(nested.ok, false);
    const encoded = tracks.parseSceneBody({ ...cameraFilter(rawTrack("bike"))!, note: "A".repeat(400) }, { fallbackDeviceId: "front-cam" });
    assert.equal(encoded.ok, false);
    const headOnly = tracks.parseSceneBody({ ...cameraFilter(rawTrack("person"))!, classes: [{ type: "Head", score: 0.9 }] }, { fallbackDeviceId: "front-cam" });
    assert.equal(!headOnly.ok && headOnly.status, 200);
    const plateClass = cameraFilter({ ...raw, classes: [{ type: "LicensePlate", plate_number: "ABC1234" }] });
    assert.equal(plateClass, null);
  });

  it("the on-camera jq filter strips images and plates and its output passes the parser", { skip: !hasJq() }, () => {
    const raw = rawTrack("truck", new Date(), 30);
    const jqPath = join(process.cwd(), "camera", "metadata-transform.jq");
    const out = execFileSync("jq", ["-c", "-f", jqPath], { input: JSON.stringify(raw) }).toString().trim();
    assert.equal(FORBIDDEN_TEXT.test(out), false);
    assert.ok(out.length < 2_000, `filtered size ${out.length}`);
    const parsed = tracks.parseSceneBody(JSON.parse(out), { fallbackDeviceId: "front-cam" });
    assert.equal(parsed.ok, true);
    assert.deepEqual(JSON.parse(out), JSON.parse(JSON.stringify(cameraFilter(raw))));
    const plateOnly = execFileSync("jq", ["-c", "-f", jqPath], { input: JSON.stringify({ id: "x", channel_id: 1, classes: [{ type: "LicensePlate", plate_number: "ABC1234" }] }) }).toString().trim();
    assert.equal(plateOnly, "null");
  });
});

describe("scene ingest route", () => {
  it("authenticates like the other ingest routes and stores text only", async () => {
    assert.equal((await scene(cameraFilter(rawTrack("person")), "wrong")).status, 401);
    const ok = await scene({ topic: "axis/front-cam/scene/track", publish_received_at: Date.now(), payload: JSON.stringify(cameraFilter(rawTrack("car"))) });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { stored: boolean };
    assert.equal(body.stored, true);
    const raw = await scene(rawTrack("car"));
    assert.equal(raw.status, 400);
    const store = await getStore();
    const all = await store.listSceneTracks("front-cam", "2000-01-01T00:00:00.000Z");
    assert.equal(all.length, 1);
    assert.deepEqual(all[0].attrs, { colors: ["red"] });
    const file = readFileSync(process.env.STORE_PATH as string, "utf8");
    assert.equal(FORBIDDEN_TEXT.test(file.replace(/"activity:rejects"[^}]*}/, "")), false, "no plate, image or face text in the stored data");
    assert.equal((await mode.getRejects(store))?.count, 1);
    const big = await sceneRoute(new Request("https://x/api/ingest/scene", { method: "POST", headers: { "content-type": "application/json", "x-ingest-secret": "test-ingest-secret" }, body: JSON.stringify(rawTrack("car", new Date(), 300)) }));
    assert.equal(big.status, 413);
    const image = await sceneRoute(new Request("https://x/api/ingest/scene", { method: "POST", headers: { "content-type": "image/jpeg", "x-ingest-secret": "test-ingest-secret" }, body: JPEG }));
    assert.equal(image.status, 415);
  });

  it("counts tracks per hour and removes synthetic tracks cleanly", async () => {
    const store = await getStore();
    const before = await store.listSceneTracks("front-cam", "2000-01-01T00:00:00.000Z");
    for (const kind of ["person", "person", "bike"] as const) await scene(cameraFilter(rawTrack(kind)));
    const dup = cameraFilter(rawTrack("person"))!;
    await scene(dup);
    const again = (await (await scene(dup)).json()) as { duplicate: boolean };
    assert.equal(again.duplicate, true);
    const hourly = await store.listSceneHourly("front-cam", "2000-01-01T00:00:00.000Z");
    const people = hourly.filter((r) => r.cls === "person" && r.zone === "all").reduce((a, r) => a + r.count, 0);
    assert.equal(people, 3);
    const state = await activity.getActivityState(store);
    assert.equal(state.facts.counts.person, 3);
    assert.match(state.summaries.daily.text, /3 people/);
    assert.equal(state.summaries.daily.source, "built-in");
    const removed = await tracks.purgeTestTracks(store, "front-cam");
    assert.equal(removed, before.length + 4);
    assert.equal((await store.listSceneTracks("front-cam", "2000-01-01T00:00:00.000Z")).length, 0);
    assert.equal((await store.listSceneHourly("front-cam", "2000-01-01T00:00:00.000Z")).length, 0);
  });

  it("tags matching timeline events with track text", () => {
    const now = new Date();
    const t = cameraFilter(rawTrack("person", now, 15))!;
    const parsed = tracks.parseSceneBody(t, { fallbackDeviceId: "front-cam" });
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const track = { ...parsed.track, deviceId: "front-cam", zones: ["yard"], ruleHits: [], receivedAt: now.toISOString() };
    const events = [
      { occurredAt: new Date(now.getTime() - 5_000).toISOString(), objectClass: "human", aiClass: null, source: "aoa" },
      { occurredAt: new Date(now.getTime() - 3_600_000).toISOString(), objectClass: "human", aiClass: null, source: "aoa" },
    ];
    const tagged = tracks.attachTrackTags(events, [track], { yard: "Yard" });
    assert.match(String((tagged[0] as { tags?: string }).tags), /person, black\/gray top, beige bottoms · carrying a bag · left to right · 15 s · in Yard/);
    assert.equal((tagged[1] as { tags?: string }).tags, undefined);
  });
});

describe("metadata-only privacy mode", () => {
  it("is off by default and sends the held images-off message when turned on", async () => {
    const store = createMemoryStore();
    assert.equal(await mode.getPrivacyMode(store), "normal");
    process.env.EMQX_API_KEY = "k";
    process.env.EMQX_API_SECRET = "s";
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: "m1" }), { status: 200 });
    }) as unknown as typeof fetch;
    const result = await mode.setPrivacyMode(store, "metadata_only", fake);
    assert.equal(result.publish.status, "published");
    assert.equal(calls[0].body.topic, "axis/front-cam/cmd/mode");
    assert.equal(calls[0].body.retain, true);
    assert.equal(JSON.parse(String(calls[0].body.payload)).images, "off");
    await mode.setPrivacyMode(store, "normal", fake);
    assert.equal(JSON.parse(String(calls[1].body.payload)).images, "on");
    delete process.env.EMQX_API_KEY;
    delete process.env.EMQX_API_SECRET;
  });

  it("drops every image unstored and blocks Snap, Peek and Describe", async () => {
    const store = await getStore();
    await store.setKv(mode.KV_PRIVACY, "metadata_only");
    const eventsBefore = await store.countEvents();
    for (const kind of ["periodic", "event", "snap"]) {
      const res = await snapshotRoute(new Request(`https://camera.example.com/api/ingest/snapshot?kind=${kind}&device=front-cam`, { method: "POST", headers: { "x-ingest-secret": "test-snap-secret", "content-type": "image/jpeg" }, body: JPEG }));
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { stored: boolean }).stored, false);
    }
    assert.equal(await store.countEvents(), eventsBefore);
    assert.equal(existsSync(mediaDir) ? readdirSync(mediaDir, { recursive: true }).length : 0, 0, "no image written");
    for (const [route, path] of [[snapRoute, "/api/snap"], [peekRoute, "/api/peek"], [describeRoute, "/api/describe"]] as const) {
      const res = await route(await ownerRequest(path));
      assert.equal(res.status, 409, path);
    }
    await store.setKv(mode.KV_PRIVACY, "normal");
  });

  it("accepts exactly one opted-in rule snapshot in metadata-only mode", async () => {
    const store = await getStore();
    await store.setKv(mode.KV_PRIVACY, "metadata_only");
    await mode.saveRules(store, [{ id: "yard-night", name: "Yard at night", cls: "person", zone: "yard", minDwellS: 10, when: "any", allowSnap: true, enabled: true }]);
    process.env.EMQX_API_KEY = "k";
    process.env.EMQX_API_SECRET = "s";
    const published: string[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      published.push(String(JSON.parse(String(init.body)).topic));
      return new Response(JSON.stringify({ id: "m2" }), { status: 200 });
    }) as unknown as typeof fetch;
    const parsed = tracks.parseSceneBody(cameraFilter(rawTrack("person", new Date(), 20, "live-"))!, { fallbackDeviceId: "front-cam" });
    assert.ok(parsed.ok);
    if (!parsed.ok) return;
    const saved = await tracks.saveSceneTrack(store, parsed, { fetchImpl: fake });
    assert.deepEqual(saved.ruleHits, ["yard-night"]);
    assert.equal(saved.snap, "requested");
    assert.deepEqual(published, ["axis/front-cam/cmd/snap"]);
    const up = await snapshotRoute(new Request("https://camera.example.com/api/ingest/snapshot?kind=snap&device=front-cam", { method: "POST", headers: { "x-ingest-secret": "test-snap-secret", "content-type": "image/jpeg" }, body: JPEG }));
    const upBody = (await up.json()) as { rule?: string; id: string };
    assert.equal(upBody.rule, "yard-night");
    const event = await store.getEvent(upBody.id);
    assert.match(String(event?.caption), /^Rule "Yard at night": person/);
    const second = await snapshotRoute(new Request("https://camera.example.com/api/ingest/snapshot?kind=snap&device=front-cam", { method: "POST", headers: { "x-ingest-secret": "test-snap-secret", "content-type": "image/jpeg" }, body: JPEG }));
    assert.equal(((await second.json()) as { stored: boolean }).stored, false, "only one frame per rule snap");
    await store.deleteSceneTracks([parsed.track.id]);
    await mode.saveRules(store, []);
    await store.setKv(mode.KV_PRIVACY, "normal");
    delete process.env.EMQX_API_KEY;
    delete process.env.EMQX_API_SECRET;
  });

  it("skips the vision call for frames when metadata-only is on", async () => {
    const store = createMemoryStore();
    await store.setKv(mode.KV_PRIVACY, "metadata_only");
    const now = new Date().toISOString();
    await store.insertEvent({ id: "e1", deviceId: "front-cam", topic: "t", receivedAt: now, occurredAt: now, source: "aoa", objectClass: "human", aiClass: null, state: "active", scenario: "yard", kind: "event", payload: {}, caption: null, captionSource: null, captionStatus: "pending", snapshotKey: "snaps/front-cam/x.jpg", snapshotContentType: "image/jpeg", alertStatus: "pending", alertReason: null, dedupeKey: "d1", createdAt: now });
    await captionAndFinalize(store, "e1");
    const event = await store.getEvent("e1");
    assert.equal(event?.captionStatus, "skipped");
    assert.equal(event?.caption, null);
  });
});

describe("text-only Grok summaries", () => {
  const facts = () => {
    const parsed = tracks.parseSceneBody(cameraFilter(rawTrack("person", new Date(), 40))!, { fallbackDeviceId: "front-cam" });
    assert.ok(parsed.ok);
    const track = { ...(parsed as Extract<typeof parsed, { ok: true }>).track, deviceId: "front-cam", zones: ["yard"], ruleHits: [], receivedAt: new Date().toISOString() };
    return activity.buildFacts([track], [], { timezone: "America/New_York", nightStart: "22:00", nightEnd: "07:00" }, new Date(), { yard: "Yard" });
  };

  it("sends only counts and short descriptions, and falls back to built-in text on failure", async () => {
    delete process.env.AI_DISABLED;
    process.env.AI_GATEWAY_API_KEY = "fake";
    let prompt = "";
    const ok = (async (args: { prompt: string }) => {
      prompt = args.prompt;
      return { text: "One person walked through the yard." };
    }) as unknown as Parameters<typeof activity.generateSummary>[3];
    const summary = await activity.generateSummary("daily", facts(), "America/New_York", ok);
    assert.equal(summary.source, "grok");
    assert.equal(/image|plate|base64|\/9j\//i.test(prompt.replace(/there are no images|never mention license plates/g, "")), false);
    assert.match(prompt, /never identify anyone/);
    const failing = (async () => {
      throw new Error("gateway down");
    }) as unknown as Parameters<typeof activity.generateSummary>[3];
    const fallback = await activity.generateSummary("unusual", facts(), "America/New_York", failing);
    assert.equal(fallback.source, "built-in");
    delete process.env.AI_GATEWAY_API_KEY;
    process.env.AI_DISABLED = "1";
  });
});

function hasJq(): boolean {
  try {
    execFileSync("jq", ["--version"]);
    return true;
  } catch {
    return false;
  }
}
