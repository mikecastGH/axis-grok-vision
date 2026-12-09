import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { readConfig } from "../src/lib/config.ts";
import { blobTtlDaysFor, deleteMedia, getMedia, putMedia } from "../src/lib/media.ts";
import { retain } from "../src/lib/retention.ts";
import { createMemoryStore } from "../src/lib/store-memory.ts";
import type { MonitorEvent } from "../src/lib/types.ts";

delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;
process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "agv-timelapse-retention-"));

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1), Buffer.from([0xff, 0xd9])]);
const NOW = new Date("2026-12-07T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const dateAgo = (days: number) => daysAgo(days).toISOString().slice(0, 10);

afterEach(() => {
  delete process.env.TIMELAPSE_RETENTION_DAYS;
});

function event(id: string, at: Date, key: string): MonitorEvent {
  return {
    id, deviceId: "front-cam", kind: "periodic", source: "video", objectClass: null, scenario: null,
    occurredAt: at.toISOString(), receivedAt: at.toISOString(), snapshotKey: key, snapshotContentType: "image/jpeg",
    caption: null, aiClass: null, captionSource: null, captionStatus: "ready", payload: {},
  } as unknown as MonitorEvent;
}

async function addTimelapse(store: ReturnType<typeof createMemoryStore>, days: number) {
  const localDate = dateAgo(days);
  const key = `timelapse/${localDate}.jpg`;
  await putMedia(key, JPEG, "image/jpeg");
  await store.upsertTimelapse({ localDate, deviceId: "front-cam", eventId: `tl-${days}`, snapshotKey: key, capturedAt: daysAgo(days).toISOString(), createdAt: daysAgo(days).toISOString() });
  return key;
}

describe("time-lapse retention", () => {
  it("defaults to 180 days and reads TIMELAPSE_RETENTION_DAYS within Blob's 1-730 limit", () => {
    assert.equal(readConfig({}).timelapseRetentionDays, 180);
    assert.equal(readConfig({ TIMELAPSE_RETENTION_DAYS: "120" }).timelapseRetentionDays, 120);
    assert.equal(readConfig({ TIMELAPSE_RETENTION_DAYS: "5000" }).timelapseRetentionDays, 730);
    assert.equal(readConfig({ TIMELAPSE_RETENTION_DAYS: "nope" }).timelapseRetentionDays, 180);
  });

  it("gives only timelapse/ keys the long Blob expiry; other images keep 7 days", () => {
    assert.equal(blobTtlDaysFor("snaps/front-cam/abc.jpg"), 7);
    assert.equal(blobTtlDaysFor("timelapse/2026-12-07.jpg"), 180);
    process.env.TIMELAPSE_RETENTION_DAYS = "90";
    assert.equal(blobTtlDaysFor("timelapse/2026-12-07.jpg"), 90);
    assert.equal(blobTtlDaysFor("snaps/front-cam/abc.jpg"), 7);
  });

  it("cleanup deletes 7-day-old events but keeps time-lapse frames until 180 days", async () => {
    const store = createMemoryStore();
    const oldEvent = event("old", daysAgo(10), "snaps/front-cam/old.jpg");
    await putMedia(oldEvent.snapshotKey!, JPEG, "image/jpeg");
    await store.insertEvent(oldEvent);
    const seasonFrame = await addTimelapse(store, 100);
    const ancientFrame = await addTimelapse(store, 200);

    const result = await retain(store, NOW);
    assert.equal(result.events, 1);
    assert.equal(await getMedia("snaps/front-cam/old.jpg"), null);
    assert.ok(await getMedia(seasonFrame), "100-day-old time-lapse frame is kept");
    assert.equal(await getMedia(ancientFrame), null, "200-day-old time-lapse frame is removed");
    assert.equal(result.timelapse, 1);
    const left = await store.listTimelapse(50);
    assert.deepEqual(left.map((f) => f.snapshotKey), [seasonFrame]);
  });

  it("honors a custom TIMELAPSE_RETENTION_DAYS in the cleanup job", async () => {
    process.env.TIMELAPSE_RETENTION_DAYS = "60";
    const store = createMemoryStore();
    const frame = await addTimelapse(store, 70);
    await retain(store, NOW);
    assert.equal(await getMedia(frame), null);
  });

  it("event-driven deletes never remove a time-lapse frame", async () => {
    const store = createMemoryStore();
    const frame = await addTimelapse(store, 30);
    await deleteMedia(frame);
    assert.ok(await getMedia(frame));
    await deleteMedia(frame, { caller: "timelapse" });
    assert.equal(await getMedia(frame), null);
  });
});
