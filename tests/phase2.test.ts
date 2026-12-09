import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { whatChanged } from "../src/lib/changed.ts";
import { cleanInsights } from "../src/lib/insights.ts";
import { ingestSnapshot } from "../src/lib/pipeline.ts";
import { isAudioSightEvent, routeSnapUpload } from "../src/lib/sight.ts";
import { createMemoryStore } from "../src/lib/store-memory.ts";
import { latestChecks, latestHealth, packageTransitions, wildlifeDiary, type InsightReading } from "../src/lib/watch.ts";
import { zonedTimeToUtc } from "../src/lib/time.ts";
import type { FrameInsights } from "../src/lib/insights.ts";
import type { PeekRequest, SceneData, SceneReading } from "../src/lib/types.ts";

delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;
process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "agv-phase2-"));
process.env.CAMERA_DEVICE_ID = "front-cam";
process.env.INLINE_TASKS = "1";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1), Buffer.from([0xff, 0xd9])]);
const zone = "America/New_York";
const at = (h: number, m = 0, day = 7) => zonedTimeToUtc(2026, 12, day, h, m, zone);

function insights(patch: Partial<FrameInsights> = {}): FrameInsights {
  return {
    v: 1,
    at: at(12).toISOString(),
    lighting: "day",
    package: { present: null, location: "", confidence: "low" },
    checks: { exterior_lights_on: null, lights_on_in_daylight: null, garage_door_open: null, garage_open_after_dark: null, bins_at_curb: null },
    health: { lens_dirty: null, spider_web: null, precipitation_on_housing: null, glare: null, framing: "unknown", note: "" },
    animals: [],
    ...patch,
  };
}
const reading = (id: string, when: Date, data: FrameInsights): InsightReading => ({ eventId: id, at: when.toISOString(), insights: data, hasImage: true });

describe("insights parsing", () => {
  it("derives daylight and after-dark checks from lighting", () => {
    const day = cleanInsights({ lighting: "day", checks: { exterior_lights_on: true, garage_door_open: true, bins_at_curb: false } }, at(12).toISOString());
    assert.equal(day?.checks.lights_on_in_daylight, true);
    assert.equal(day?.checks.garage_open_after_dark, null);
    const night = cleanInsights({ lighting: "night_or_ir", checks: { exterior_lights_on: true, garage_door_open: true } }, at(22).toISOString());
    assert.equal(night?.checks.lights_on_in_daylight, null);
    assert.equal(night?.checks.garage_open_after_dark, true);
  });

  it("turns junk values into null/unknown and cleans animals", () => {
    const cleaned = cleanInsights(
      { lighting: "weird", package: { present: "yes", confidence: "sure" }, health: { framing: "maybe" }, animals: [{ species: "  Deer ", confidence: "medium" }, { species: "" }] },
      at(12).toISOString(),
    );
    assert.equal(cleaned?.lighting, "day");
    assert.equal(cleaned?.package.present, null);
    assert.equal(cleaned?.package.confidence, "low");
    assert.equal(cleaned?.health.framing, "unknown");
    assert.deepEqual(cleaned?.animals, [{ species: "deer", confidence: "medium" }]);
    assert.equal(cleanInsights(null, at(12).toISOString()), null);
  });
});

describe("package watch", () => {
  it("logs appeared and gone only on confident changes", () => {
    const pkg = (present: boolean | null, confidence: "low" | "medium" | "high") => insights({ package: { present, location: "steps", confidence } });
    const readings = [
      reading("a", at(9), pkg(false, "high")),
      reading("b", at(11), pkg(true, "high")),
      reading("c", at(12), pkg(null, "low")),
      reading("d", at(13), pkg(false, "low")),
      reading("e", at(15), pkg(false, "medium")),
    ];
    const changes = packageTransitions(readings);
    assert.deepEqual(changes.map((c) => [c.kind, c.eventId]), [["appeared", "b"], ["gone", "e"]]);
  });
});

describe("checks, health, wildlife", () => {
  it("uses the latest known value and skips unknowns", () => {
    const readings = [
      reading("a", at(9), insights({ checks: { ...insights().checks, bins_at_curb: true } })),
      reading("b", at(10), insights()),
    ];
    const bins = latestChecks(readings).find((c) => c.key === "bins");
    assert.equal(bins?.value, true);
  });

  it("reports framing changes and health flags", () => {
    const readings = [reading("a", at(9), insights({ health: { ...insights().health, framing: "changed", glare: true } }))];
    const health = latestHealth(readings);
    assert.equal(health.framing.value, "changed");
    assert.equal(health.items.find((i) => i.key === "glare")?.value, true);
  });

  it("builds a weekly wildlife recap", () => {
    const readings = [
      reading("a", at(9, 0, 6), insights({ animals: [{ species: "deer", confidence: "high" }] })),
      reading("b", at(9, 0, 7), insights({ animals: [{ species: "deer", confidence: "low" }, { species: "squirrel", confidence: "medium" }] })),
    ];
    const diary = wildlifeDiary(readings, 7 * 86_400_000, at(12, 0, 7));
    assert.deepEqual(diary.weekly, [{ species: "deer", count: 2 }, { species: "squirrel", count: 1 }]);
    assert.equal(diary.entries.length, 3);
  });
});

describe("what changed", () => {
  const f = (value: string) => ({ value, confidence: "high" as const });
  const scene = (patch: Partial<SceneData>): SceneData => ({ sky: f("clear"), light: f("bright"), lawn: f("short"), leaves: f("none"), snow: f("none"), walkway: f("clear"), plants: f("healthy"), notable: "", ...patch });
  const r = (id: string, when: Date, data: SceneData): SceneReading => ({ id, eventId: id, observedAt: when.toISOString(), model: "m", data, createdAt: when.toISOString() });

  it("compares today's morning reading with the previous day", () => {
    const readings = [
      r("y", at(7, 10, 6), scene({ snow: f("none") })),
      r("t", at(7, 5, 7), scene({ snow: f("covered"), notable: "Snow on the steps" })),
    ];
    const result = whatChanged(readings, zone, at(9, 0, 7));
    assert.equal(result.status, "ok");
    assert.ok(result.changes.some((c) => /Snow on the lawn went from none to covered/.test(c)));
    assert.ok(result.changes.some((c) => /Noted today: Snow on the steps/.test(c)));
  });

  it("says when there is nothing to compare", () => {
    assert.equal(whatChanged([], zone, at(9)).status, "no_today");
    assert.equal(whatChanged([r("t", at(7, 0, 7), scene({}))], zone, at(9, 0, 7)).status, "no_previous");
  });
});

describe("snap upload routing", () => {
  const peek = (patch: Partial<PeekRequest> = {}): PeekRequest => ({
    id: "p1", deviceId: "front-cam", requestedAt: at(12).toISOString(), question: null, status: "waiting", answer: null, model: null,
    inputTokens: null, outputTokens: null, costUsd: null, frameAt: null, blobCheck: null, detail: null, updatedAt: at(12).toISOString(), ...patch,
  });

  it("gives the frame to a pending Snap now even when a Peek is waiting", async () => {
    const store = createMemoryStore();
    await store.insertPeek(peek());
    await store.insertSnap({ id: "s1", deviceId: "front-cam", topic: "t", requestedAt: at(12).toISOString(), status: "published", emqxMessageId: null, eventId: null, detail: null });
    const routed = await routeSnapUpload(store, "front-cam", at(12, 0));
    assert.equal(routed.route, "snap");
    assert.equal((await store.getPeek("p1"))?.status, "waiting");
  });

  it("lets Peek claim the frame when nothing saved is waiting, and links Snap now at ingest", async () => {
    const store = createMemoryStore();
    await store.insertPeek(peek());
    const first = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "snap", deviceId: "front-cam", receivedAt: at(12, 0) });
    assert.equal(first.peek, true);
    await store.insertSnap({ id: "s2", deviceId: "front-cam", topic: "t", requestedAt: at(12, 1).toISOString(), status: "published", emqxMessageId: null, eventId: null, detail: null });
    const second = await ingestSnapshot(store, { bytes: JPEG, contentType: "image/jpeg", kind: "snap", deviceId: "front-cam", receivedAt: at(12, 1) });
    assert.equal(second.peek, undefined);
    assert.equal((await store.getSnap("s2"))?.eventId, second.id);
  });

  it("recognizes audio events that should trigger a sight snap", () => {
    assert.equal(isAudioSightEvent({ source: "audio", objectClass: "glass_break" }), true);
    assert.equal(isAudioSightEvent({ source: "audio", objectClass: "level" }), false);
    assert.equal(isAudioSightEvent({ source: "video", objectClass: "glass_break" }), false);
  });
});
