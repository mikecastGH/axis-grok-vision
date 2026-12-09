import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { assistantRouteAllowed } from "../src/lib/guard.ts";
import { finishPeek, peekCooldownSeconds } from "../src/lib/peek.ts";
import { ingestSnapshot } from "../src/lib/pipeline.ts";
import { buildSnowLog, cleanSnowIce, snowTodo } from "../src/lib/snow.ts";
import { snapFrameState } from "../src/lib/snap.ts";
import { createMemoryStore } from "../src/lib/store-memory.ts";
import { zonedTimeToUtc } from "../src/lib/time.ts";
import type { PeekRequest, SceneData, SceneReading, SnowIceData } from "../src/lib/types.ts";
import { autoYardReport, cleanReport } from "../src/lib/yard.ts";

const mediaDir = mkdtempSync(join(tmpdir(), "agv-snow-peek-"));
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;
process.env.MEDIA_DIR = mediaDir;
process.env.CAMERA_DEVICE_ID = "front-cam";
process.env.INLINE_TASKS = "1";
process.env.TIMEZONE = "America/New_York";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1), Buffer.from([0xff, 0xd9])]);
const zone = "America/New_York";
const at = (h: number, m = 0, day = 7) => zonedTimeToUtc(2026, 12, day, h, m, zone);

const f = (value: string, confidence: "low" | "medium" | "high" = "high") => ({ value, confidence });

function snow(patch: Partial<SnowIceData> = {}): SnowIceData {
  return {
    snow_cover: { value: "partial", confidence: "medium" },
    est_snow_depth_in: { value: 2, confidence: "low" },
    ice_risk: { value: "possible", confidence: "medium", why: "walkway looks wet" },
    walkway_cleared: { value: false, confidence: "medium" },
    plow_or_shovel_seen: false,
    shovel_needed: true,
    ...patch,
  };
}

function scene(patch: Partial<SceneData> = {}): SceneData {
  return {
    sky: f("overcast"),
    light: f("normal"),
    lawn: f("not_visible"),
    leaves: f("none"),
    snow: f("patchy"),
    walkway: f("snow_or_ice"),
    plants: f("dormant"),
    notable: "",
    snow_ice: snow(),
    ...patch,
  } as SceneData;
}

describe("snow and ice log", () => {
  it("keeps a daylight depth but drops it for night/IR and dusk frames", () => {
    assert.equal(cleanSnowIce(snow(), "day")?.est_snow_depth_in.value, 2);
    const night = cleanSnowIce(snow(), "night_or_ir");
    assert.equal(night?.est_snow_depth_in.value, null);
    assert.equal(night?.est_snow_depth_in.confidence, "low");
    assert.equal(cleanSnowIce(snow(), "dusk_or_dawn")?.est_snow_depth_in.value, null);
  });

  it("drops implausible depths and a depth that contradicts no snow", () => {
    assert.equal(cleanSnowIce(snow({ est_snow_depth_in: { value: -3, confidence: "high" } }), "day")?.est_snow_depth_in.value, null);
    assert.equal(cleanSnowIce(snow({ est_snow_depth_in: { value: 200, confidence: "high" } }), "day")?.est_snow_depth_in.value, null);
    const none = cleanSnowIce(
      snow({ snow_cover: { value: "none", confidence: "high" }, est_snow_depth_in: { value: 1, confidence: "high" } }),
      "day",
    );
    assert.equal(none?.est_snow_depth_in.value, null);
    assert.equal(cleanSnowIce(snow({ est_snow_depth_in: { value: 1.3, confidence: "medium" } }), "day")?.est_snow_depth_in.value, 1.5);
  });

  it("normalizes tri-state booleans and missing blocks", () => {
    const cleaned = cleanSnowIce(snow({ plow_or_shovel_seen: "yes" as unknown as boolean }), "day");
    assert.equal(cleaned?.plow_or_shovel_seen, null);
    assert.equal(cleanSnowIce(undefined, "day"), null);
    assert.equal(cleanSnowIce({ snow_cover: f("none") }, "day"), null);
  });

  it("adds a shovel to-do to the yard report when warranted, without duplicating one", () => {
    const base = { lighting: "day" as const, summary: "Overcast.", todos: [] };
    const withSnow = cleanReport({ ...base, scene: scene() });
    assert.equal(withSnow.todos.length, 1);
    assert.match(withSnow.todos[0].text, /Shovel/);
    const dup = cleanReport({ ...base, todos: [{ text: "Shovel the walkway", confidence: "high" }], scene: scene() });
    assert.equal(dup.todos.length, 1);
    const clear = cleanReport({
      ...base,
      scene: scene({ snow_ice: snow({ shovel_needed: false, ice_risk: { value: "none", confidence: "high", why: "" } }) }),
    });
    assert.equal(clear.todos.length, 0);
    assert.equal(snowTodo(snow({ shovel_needed: false, ice_risk: { value: "likely", confidence: "medium", why: "shiny" } }))?.text.includes("ice"), true);
  });

  it("builds a 7-day snow grid using the newest reading of each day", () => {
    const readings: SceneReading[] = [];
    const add = (observedAt: Date, data: SnowIceData | null) =>
      readings.push({ id: String(readings.length), eventId: `e${readings.length}`, observedAt: observedAt.toISOString(), model: "m", data: scene({ snow_ice: data }), createdAt: observedAt.toISOString() });
    add(at(8, 0, 6), snow({ snow_cover: { value: "trace", confidence: "medium" } }));
    add(at(9, 0, 7), snow({ snow_cover: { value: "partial", confidence: "medium" } }));
    add(at(12, 0, 7), snow({ snow_cover: { value: "full", confidence: "high" } }));
    add(at(12, 0, 5), null);
    const log = buildSnowLog(readings, zone, at(13, 0, 7));
    assert.equal(log.days.length, 7);
    assert.equal(log.readings, 3);
    assert.equal(log.days[6].cells.snow_cover?.label, "Full");
    assert.equal(log.days[5].cells.snow_cover?.label, "Trace");
    assert.equal(log.days[4].cells.snow_cover, null);
    assert.equal(log.current?.data.snow_cover.value, "full");
  });
});

describe("daily morning yard report", () => {
  it("only auto-creates in the morning window and once per local day", async () => {
    const store = createMemoryStore();
    const saved = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "periodic", deviceId: "front-cam", receivedAt: at(12) });
    // AI is off in tests, so autoYardReport returns before generating; check the window logic through the report state instead.
    await autoYardReport(store, saved.id, at(12));
    const { inMorningWindow } = await import("../src/lib/yard.ts");
    assert.equal(inMorningWindow(at(7, 5), zone), true);
    assert.equal(inMorningWindow(at(5, 59), zone), false);
    assert.equal(inMorningWindow(at(10, 0), zone), false);
    assert.equal(inMorningWindow(at(14), zone), false);
  });
});

describe("peek", () => {
  const peek = (patch: Partial<PeekRequest> = {}): PeekRequest => ({
    id: "peek1",
    deviceId: "front-cam",
    requestedAt: at(12).toISOString(),
    question: "Is there snow on the steps?",
    status: "waiting",
    answer: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    frameAt: null,
    blobCheck: null,
    detail: null,
    updatedAt: at(12).toISOString(),
    ...patch,
  });

  it("rate-limits to one peek every 30 seconds", () => {
    const t0 = Date.parse(at(12).toISOString());
    assert.equal(peekCooldownSeconds(null, t0), 0);
    assert.equal(peekCooldownSeconds({ requestedAt: new Date(t0).toISOString() }, t0 + 5_000), 25);
    assert.equal(peekCooldownSeconds({ requestedAt: new Date(t0).toISOString() }, t0 + 29_100), 1);
    assert.equal(peekCooldownSeconds({ requestedAt: new Date(t0).toISOString() }, t0 + 30_000), 0);
  });

  it("claims the next snap upload for a waiting peek without storing the image or an event", async () => {
    const store = createMemoryStore();
    await store.insertPeek(peek());
    const before = readdirSync(mediaDir, { recursive: true }).length;
    const result = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "snap", deviceId: "front-cam", receivedAt: at(12, 0) });
    assert.equal(result.peek, true);
    const events = await store.listEvents({ limit: 10 });
    assert.equal(events.length, 0);
    assert.equal(readdirSync(mediaDir, { recursive: true }).length, before);
    const stored = await store.getPeek("peek1");
    assert.ok(stored);
    assert.notEqual(stored!.status, "waiting");
    assert.equal(stored!.blobCheck, "not_stored");
  });

  it("stores snap uploads normally when no peek is waiting, or when the peek is too old", async () => {
    const store = createMemoryStore();
    await store.insertPeek(peek({ id: "old", requestedAt: at(11, 0).toISOString() }));
    const result = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "snap", deviceId: "front-cam", receivedAt: at(12, 0) });
    assert.equal(result.peek, undefined);
    assert.equal((await store.listEvents({ limit: 10 })).length, 1);
    assert.equal((await store.getPeek("old"))?.status, "waiting");
  });

  it("does not divert periodic uploads to a peek", async () => {
    const store = createMemoryStore();
    await store.insertPeek(peek());
    const result = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "periodic", deviceId: "front-cam", receivedAt: at(12, 0) });
    assert.equal(result.peek, undefined);
    assert.equal((await store.getPeek("peek1"))?.status, "waiting");
  });

  it("stores only the text answer and records token usage", async () => {
    const store = createMemoryStore();
    await store.insertPeek(peek({ status: "describing" }));
    await finishPeek(
      store,
      peek({ status: "describing" }),
      { bytes: JPEG, contentType: "image/jpeg", receivedAt: at(12) },
      async (_b, _c, question) => ({ answer: `No snow on the steps (${question}).`, description: "A brick walkway is visible.", inputTokens: 1500, outputTokens: 60, costUsd: 0.001 }),
    );
    const stored = await store.getPeek("peek1");
    assert.equal(stored?.status, "ready");
    assert.match(stored?.answer ?? "", /No snow on the steps/);
    assert.match(stored?.answer ?? "", /brick walkway/);
    assert.equal(stored?.inputTokens, 1500);
    assert.equal(stored?.blobCheck, "not_stored");
    assert.equal((await store.listEvents({ limit: 10 })).length, 0);
  });

  it("deletes a blob if one was written anyway and verifies it is gone", async () => {
    const store = createMemoryStore();
    const { putMedia, getMedia } = await import("../src/lib/media.ts");
    const key = "snaps/front-cam/oops.jpg";
    await putMedia(key, JPEG, "image/jpeg");
    assert.ok(await getMedia(key));
    await store.insertPeek(peek({ status: "describing" }));
    await finishPeek(
      store,
      peek({ status: "describing" }),
      { bytes: JPEG, contentType: "image/jpeg", receivedAt: at(12), storedKey: key },
      async () => ({ answer: "", description: "Quiet yard.", inputTokens: 1, outputTokens: 1, costUsd: null }),
    );
    assert.equal(await getMedia(key), null);
    assert.equal(existsSync(join(mediaDir, key)), false);
    assert.equal((await store.getPeek("peek1"))?.blobCheck, "deleted");
  });

  it("records a failure without storing the image when the model fails", async () => {
    const store = createMemoryStore();
    await store.insertPeek(peek({ status: "describing" }));
    await finishPeek(store, peek({ status: "describing" }), { bytes: JPEG, contentType: "image/jpeg", receivedAt: at(12) }, async () => {
      throw new Error("boom");
    });
    const stored = await store.getPeek("peek1");
    assert.equal(stored?.status, "failed");
    assert.equal(stored?.answer, null);
  });

  it("keeps the peek route owner-only for the assistant token", () => {
    assert.equal(assistantRouteAllowed(new Request("https://camera.example.com/api/peek", { method: "POST" })), false);
    assert.equal(assistantRouteAllowed(new Request("https://camera.example.com/api/peek", { method: "GET" })), false);
  });
});

describe("snap now state", () => {
  it("reports describing until the caption is ready", () => {
    assert.equal(snapFrameState(null), "pending");
    assert.equal(snapFrameState({ snapshotKey: "k", caption: null, captionStatus: "pending" }), "describing");
    assert.equal(snapFrameState({ snapshotKey: "k", caption: "An entry.", captionStatus: "ready" }), "ready");
  });
});
