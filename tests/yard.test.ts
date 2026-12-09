import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { aiConfigured } from "../src/lib/config.ts";
import { isDaylight, sunTimes } from "../src/lib/daylight.ts";
import { assistantRouteAllowed } from "../src/lib/guard.ts";
import { ingestSnapshot } from "../src/lib/pipeline.ts";
import { createMemoryStore } from "../src/lib/store-memory.ts";
import { zonedTimeToUtc } from "../src/lib/time.ts";
import { buildTrend } from "../src/lib/scene.ts";
import { autoYardReport, cleanReport, getYardState, refreshYard, yardMarker } from "../src/lib/yard.ts";
import type { SceneData, SceneReading } from "../src/lib/types.ts";

delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;
process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "agv-yard-"));
process.env.CAMERA_DEVICE_ID = "front-cam";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1), Buffer.from([0xff, 0xd9])]);
const zone = "America/New_York";
function scene(patch: Partial<SceneData> = {}): SceneData {
  const f = (value: string) => ({ value, confidence: "high" as const });
  return { sky: f("clear"), light: f("bright"), lawn: f("short"), leaves: f("none"), snow: f("none"), walkway: f("clear"), plants: f("healthy"), notable: "", ...patch };
}
const at = (h: number, m = 0, day = 7) => zonedTimeToUtc(2026, 12, day, h, m, zone);

describe("yard report", () => {
  it("treats the Vercel runtime as AI-ready but honors the kill switch", () => {
    assert.equal(aiConfigured({} as NodeJS.ProcessEnv), false);
    assert.equal(aiConfigured({ VERCEL: "1" } as NodeJS.ProcessEnv), true);
    assert.equal(aiConfigured({ VERCEL: "1", AI_DISABLED: "1" } as NodeJS.ProcessEnv), false);
  });

  it("computes plausible December sunrise and sunset for a mid-latitude location", () => {
    const sun = sunTimes(at(12), 39.8, -98.6);
    assert.ok(sun);
    const rise = Number(new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", hourCycle: "h23" }).format(sun.sunrise));
    const set = Number(new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", hourCycle: "h23" }).format(sun.sunset));
    assert.ok(rise >= 7 && rise <= 9, `sunrise hour ${rise}`);
    assert.ok(set >= 17 && set <= 19, `sunset hour ${set}`);
    assert.equal(isDaylight(at(12), zone), true);
    assert.equal(isDaylight(at(6, 30), zone), false);
    assert.equal(isDaylight(at(18, 30), zone), false);
    assert.equal(isDaylight(at(21), zone), false);
    assert.equal(isDaylight(zonedTimeToUtc(2026, 6, 21, 18, 0, zone), zone), true);
  });

  it("trims text and caps to-dos at five", () => {
    const todos = Array.from({ length: 8 }, (_, i) => ({ text: `  Chore   ${i} `, confidence: "medium" as const }));
    const cleaned = cleanReport({ lighting: "day", summary: "  Clear   and bright. ", todos, scene: scene() });
    assert.equal(cleaned.todos.length, 5);
    assert.equal(cleaned.todos[0].text, "Chore 0");
    assert.equal(cleaned.summary, "Clear and bright.");
  });

  it("builds a 7-day trend with the most common usable value per day and change lines", () => {
    const readings: SceneReading[] = [];
    const add = (day: number, hour: number, patch: Partial<SceneData>) =>
      readings.push({ id: `r${readings.length}`, eventId: `e${readings.length}`, observedAt: at(hour, 0, day).toISOString(), model: "m", data: scene(patch), createdAt: "x" });
    add(1, 10, { leaves: { value: "light", confidence: "high" }, lawn: { value: "short", confidence: "high" } });
    add(1, 12, { leaves: { value: "light", confidence: "medium" } });
    add(5, 11, { leaves: { value: "heavy", confidence: "high" }, lawn: { value: "medium", confidence: "low" } });
    add(6, 11, { sky: { value: "rain", confidence: "high" }, leaves: { value: "heavy", confidence: "high" } });
    const trend = buildTrend(readings, zone, at(15, 0, 7), 7);
    assert.equal(trend.days.length, 7);
    assert.equal(trend.total, 4);
    const first = trend.days[0];
    assert.equal(first.cells.leaves?.value, "light");
    assert.equal(first.cells.leaves?.count, 2);
    assert.equal(trend.days[4].cells.lawn, null, "low confidence is left out");
    assert.equal(trend.days[5].cells.sky?.value, "rain");
    assert.ok(trend.changes.some((line) => line.startsWith("Leaf cover went from light to heavy")));
    assert.equal(trend.changes.some((line) => line.startsWith("Lawn")), false);
  });

  it("caches per snapshot, regenerates on force, and skips night frames", async () => {
    const store = createMemoryStore();
    const noon = at(12);
    const dark = at(12, 15);
    const a = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "periodic", receivedAt: noon });
    const b = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "periodic", receivedAt: dark });
    let calls = 0;
    const generate = async () => {
      calls += 1;
      return { lighting: "day" as const, summary: `Report ${calls}.`, todos: [{ text: "Rake the leaves", confidence: "high" as const }], scene: scene() };
    };
    const now = at(12, 20);
    const first = await refreshYard(store, { now, generate });
    assert.equal(first.status, "ok");
    assert.equal(calls, 1);
    assert.ok(first.status === "ok" && first.report.eventId === b.id, "uses the newest daylight frame");
    const again = await refreshYard(store, { now: at(14), generate });
    assert.ok(again.status === "ok" && again.cached);
    assert.equal(calls, 1);
    const forced = await refreshYard(store, { now: at(14), generate, force: true });
    assert.ok(forced.status === "ok" && !forced.cached);
    assert.equal(calls, 2);
    const tooSoon = await refreshYard(store, { now: new Date(at(14).getTime() + 5000), generate, force: true });
    assert.ok(tooSoon.status === "ok" && tooSoon.cached);
    assert.equal(calls, 2);
    assert.equal(yardMarker((await store.getEvent(b.id))!)?.status, "ok");
    assert.equal(yardMarker((await store.getEvent(a.id))!), null);
    const state = await getYardState(store, at(14, 1));
    assert.equal(state.report?.summary, "Report 2.");
    assert.equal(state.trend.total, 1, "one scene reading per snapshot, replaced on regenerate");
  });

  it("marks an infrared frame skipped and falls back to the previous daylight frame", async () => {
    const store = createMemoryStore();
    const early = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "periodic", receivedAt: at(11) });
    const late = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "snap", receivedAt: at(12) });
    let n = 0;
    const generate = async () => {
      n += 1;
      return n === 1
        ? { lighting: "night_or_ir" as const, summary: "Dark.", todos: [], scene: scene() }
        : { lighting: "day" as const, summary: "Clear.", todos: [], scene: scene() };
    };
    const result = await refreshYard(store, { now: at(12, 5), generate });
    assert.ok(result.status === "ok" && result.report.eventId === early.id);
    assert.equal(yardMarker((await store.getEvent(late.id))!)?.status, "skipped");
  });

  it("returns no_daylight_frame when only night frames exist, and records a failure marker on model errors", async () => {
    const store = createMemoryStore();
    await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "periodic", receivedAt: at(23) });
    const none = await refreshYard(store, { now: at(23, 5), generate: async () => { throw new Error("should not run"); } });
    assert.equal(none.status, "no_daylight_frame");
    const day = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "periodic", receivedAt: at(12) });
    const failed = await refreshYard(store, { now: at(12, 5), generate: async () => { throw new Error("no_zdr_providers_available"); } });
    assert.equal(failed.status, "failed");
    assert.equal(yardMarker((await store.getEvent(day.id))!)?.status, "failed");
    const state = await getYardState(store, at(12, 6));
    assert.ok(state.lastFailureAt);
    assert.equal(state.report, null);
  });

  it("does nothing automatically when AI is off", async () => {
    const store = createMemoryStore();
    const saved = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "periodic", receivedAt: at(12) });
    process.env.AI_DISABLED = "1";
    await autoYardReport(store, saved.id, at(12, 1));
    delete process.env.AI_DISABLED;
    assert.equal(yardMarker((await store.getEvent(saved.id))!), null);
  });

  it("keeps the yard route owner-only for the assistant token", () => {
    assert.equal(assistantRouteAllowed(new Request("https://camera.example.com/api/yard", { method: "POST" })), false);
    assert.equal(assistantRouteAllowed(new Request("https://camera.example.com/api/yard", { method: "GET" })), false);
  });
});
