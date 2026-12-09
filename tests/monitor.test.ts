import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { decideAlert } from "../src/lib/alerts.ts";
import { answerFromLog, answerHouse } from "../src/lib/chat.ts";
import { readConfig } from "../src/lib/config.ts";
import { applyVision, captionAndFinalize, ingestMqtt, ingestSnapshot } from "../src/lib/pipeline.ts";
import { stripPrivate } from "../src/lib/privacy.ts";
import { extractJpeg } from "../src/lib/parse.ts";
import { retain } from "../src/lib/retention.ts";
import { buildPublishBody, publishSnapCommand } from "../src/lib/snap.ts";
import { createMemoryStore } from "../src/lib/store-memory.ts";
import { buildMorningStory, morningFlexEnabled } from "../src/lib/story.ts";
import { isNightAt, zonedTimeToUtc } from "../src/lib/time.ts";
import { putMedia } from "../src/lib/media.ts";
import type { MonitorEvent } from "../src/lib/types.ts";

process.env.AI_DISABLED = "1";
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.BLOB_STORE_ID;
process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "agv-media-"));
process.env.CAMERA_DEVICE_ID = "front-cam";

const TINY_JPEG = Buffer.from(
  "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",
  "base64",
);

const NIGHT = "2026-12-07T04:30:00.000Z";
const LATER_NIGHT = "2026-12-07T04:32:00.000Z";
const DAY = "2026-12-07T15:00:00.000Z";
const MORNING = new Date("2026-12-07T12:05:00.000Z");

function mqtt(partial: Record<string, unknown>) {
  return {
    topic: "axis/front-cam/event/aoa",
    clientid: "axis-front-cam",
    qos: 1,
    source: "aoa",
    class: "human",
    state: "active",
    scenario: "yard",
    ...partial,
  };
}

describe("axis grok vision monitor", () => {
  it("accepts the Hobby 8 AM landing unless flex is turned off", () => {
    assert.equal(morningFlexEnabled({} as NodeJS.ProcessEnv), true);
    assert.equal(morningFlexEnabled({ MORNING_FLEX: "1" } as NodeJS.ProcessEnv), true);
    assert.equal(morningFlexEnabled({ MORNING_FLEX: "0" } as NodeJS.ProcessEnv), false);
  });

  it("treats 10 PM through 7 AM local time as night", () => {
    const zone = "UTC";
    const evening = zonedTimeToUtc(2026, 12, 6, 22, 0, zone);
    const before = zonedTimeToUtc(2026, 12, 6, 21, 59, zone);
    const dawn = zonedTimeToUtc(2026, 12, 7, 6, 59, zone);
    const morning = zonedTimeToUtc(2026, 12, 7, 7, 0, zone);
    assert.equal(isNightAt(evening, "22:00", "07:00", zone), true);
    assert.equal(isNightAt(before, "22:00", "07:00", zone), false);
    assert.equal(isNightAt(dawn, "22:00", "07:00", zone), true);
    assert.equal(isNightAt(morning, "22:00", "07:00", zone), false);
  });

  it("strips face, plate, clothing, and audio payloads", () => {
    const clean = stripPrivate({
      class: "human",
      face: { box: [1, 2] },
      licensePlate: "ABC123",
      attributes: { upperClothingColor: "blue", confidence: 0.4 },
      audio: "AAAA",
      audio_level: 80,
    });
    assert.equal(clean.class, "human");
    assert.equal("face" in clean, false);
    assert.equal("licensePlate" in clean, false);
    assert.equal("audio" in clean, false);
    assert.deepEqual(clean.attributes, { confidence: 0.4 });
  });

  it("ingests an event, attaches a snapshot, mocks a caption, and queues an alert", async () => {
    const store = createMemoryStore();
    const saved = await ingestMqtt(store, mqtt({ publish_received_at: Date.parse(NIGHT) }));
    const shot = await ingestSnapshot(store, { bytes: TINY_JPEG, contentType: "image/jpeg", kind: "event", receivedAt: new Date(NIGHT) });
    assert.equal(shot.id, saved.id);
    await captionAndFinalize(store, saved.id);
    const event = await store.getEvent(saved.id);
    assert.ok(event?.snapshotKey);
    assert.equal(event?.caption, "A person is in the camera's view.");
    assert.equal(event?.aiClass, "person");
    assert.equal(event?.captionSource, "mock");
    assert.equal(event?.alertStatus, "queued");
    const alerts = await store.alertsForEvent(saved.id);
    assert.equal(alerts[0]?.status, "queued");
    assert.match(alerts[0]?.body ?? "", /person/i);
  });

  it("debounces a repeat, stays quiet by day, and does not alert on an animal", async () => {
    const store = createMemoryStore();
    const first = await ingestMqtt(store, mqtt({ publish_received_at: Date.parse(NIGHT), scenario: "one" }));
    await captionAndFinalize(store, (await ingestSnapshot(store, { bytes: TINY_JPEG, contentType: "image/jpeg", kind: "event", receivedAt: new Date(NIGHT) })).id);
    const second = await ingestMqtt(store, mqtt({ publish_received_at: Date.parse(LATER_NIGHT), scenario: "two" }));
    await captionAndFinalize(store, second.id);
    assert.equal((await store.getEvent(second.id))?.alertStatus, "debounced");

    const day = await ingestMqtt(store, mqtt({ publish_received_at: Date.parse(DAY), scenario: "day" }));
    await finalizeOnly(store, day.id);
    assert.equal((await store.getEvent(day.id))?.alertStatus, "suppressed");

    const animal = await ingestMqtt(store, mqtt({ publish_received_at: "2026-12-07T05:10:00.000Z", scenario: "fox" }));
    await applyVision(store, animal.id, { caption: "A fox crossed the yard.", class: "animal", source: "mock" });
    const fox = await store.getEvent(animal.id);
    assert.equal(fox?.aiClass, "animal");
    assert.equal(fox?.alertStatus, "suppressed");
    assert.match(fox?.alertReason ?? "", /animal/i);
    assert.notEqual(first.id, second.id);
  });

  it("alerts on glass break during the day and ignores periodic frames", async () => {
    const store = createMemoryStore();
    const audio = await ingestMqtt(store, mqtt({
      topic: "axis/front-cam/event/audio",
      source: "audio",
      class: "glass_break",
      scenario: "glass",
      publish_received_at: Date.parse(DAY),
    }));
    await finalizeOnly(store, audio.id);
    assert.equal((await store.getEvent(audio.id))?.alertStatus, "queued");

    const periodic = await ingestSnapshot(store, { bytes: TINY_JPEG, contentType: "image/jpeg", kind: "periodic", receivedAt: new Date(DAY) });
    await captionAndFinalize(store, periodic.id);
    assert.equal((await store.getEvent(periodic.id))?.alertStatus, "suppressed");
    assert.equal((await store.getEvent(periodic.id))?.kind, "periodic");
  });

  it("answers from the log and can call a search tool", async () => {
    const store = createMemoryStore();
    await store.insertEvent(sample("fox", "2026-12-07T08:08:00.000Z", "animal", "A fox crossed the yard and sniffed near the steps."));
    await store.insertEvent(sample("person", "2026-12-07T04:30:00.000Z", "person", "A person walked up the front path."));
    const local = await answerFromLog(store, "When did the fox show up?");
    assert.deepEqual(local.toolsUsed, ["searchEvents"]);
    assert.match(local.answer, /fox/i);

    const tools: string[] = [];
    const usage = {
      inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 5, text: 5, reasoning: undefined },
    };
    const model = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [{ type: "tool-call", toolCallId: "call-1", toolName: "searchEvents", input: "{\"aiClass\":\"animal\"}" }],
          finishReason: { unified: "tool-calls", raw: undefined },
          usage,
          warnings: [],
        },
        {
          content: [{ type: "text", text: "A fox showed up at 3:08 AM." }],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        },
      ],
    });
    const answered = await answerHouse(store, "When did the fox show up?", [], model);
    assert.equal(answered.answer, "A fox showed up at 3:08 AM.");
    assert.ok(answered.toolsUsed.includes("searchEvents"));
    void tools;
  });

  it("writes a morning story with up to three frames", async () => {
    const store = createMemoryStore();
    const saved = await ingestMqtt(store, mqtt({ publish_received_at: Date.parse(NIGHT) }));
    await ingestSnapshot(store, { bytes: TINY_JPEG, contentType: "image/jpeg", kind: "event", receivedAt: new Date(NIGHT) });
    await captionAndFinalize(store, saved.id);
    const result = await buildMorningStory(store, MORNING, { force: true });
    assert.ok(result.story);
    assert.match(result.story?.body ?? "", /person/i);
    assert.ok((result.story?.frameEventIds.length ?? 0) >= 1);
    assert.ok((result.story?.frameEventIds.length ?? 0) <= 3);
  });

  it("deletes events and files older than the retention window", async () => {
    const store = createMemoryStore();
    const old = sample("old", "2026-11-01T04:00:00.000Z", "person", "An old visit.");
    old.snapshotKey = "snaps/front-cam/old.jpg";
    await putMedia(old.snapshotKey, TINY_JPEG, "image/jpeg");
    await store.insertEvent(old);
    const removed = await retain(store, new Date("2026-12-07T12:00:00.000Z"));
    assert.equal(removed.events, 1);
    assert.equal(await store.getEvent("old"), null);
    const { getMedia } = await import("../src/lib/media.ts");
    assert.equal(await getMedia("snaps/front-cam/old.jpg"), null);
  });

  it("publishes snap commands to the v5 REST endpoint", async () => {
    const body = buildPublishBody("axis/front-cam/cmd/snap", "req-1", "2026-12-07T00:00:00.000Z");
    assert.equal(body.qos, 1);
    assert.equal(body.retain, false);
    assert.equal(body.payload_encoding, "plain");
    assert.match(body.payload, /req-1/);
    const config = { ...readConfig(), emqxApiBase: "https://broker.example.com:8443/api/v5", emqxApiKey: "app", emqxApiSecret: "secret", deviceId: "front-cam" };
    let seen = "";
    const result = await publishSnapCommand(config, "req-1", "2026-12-07T00:00:00.000Z", (async (url: string | URL, init?: RequestInit) => {
      seen = String(url);
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), `Basic ${Buffer.from("app:secret").toString("base64")}`);
      const parsed = JSON.parse(String(init?.body));
      assert.equal(parsed.topic, "axis/front-cam/cmd/snap");
      return new Response(JSON.stringify({ message: "no_matching_subscribers", reason_code: 16 }), { status: 202 });
    }) as typeof fetch);
    assert.equal(seen, "https://broker.example.com:8443/api/v5/publish");
    assert.equal(result.status, "no_subscriber");
    const jpeg = extractJpeg(Buffer.concat([Buffer.from("junk"), TINY_JPEG, Buffer.from("tail")]));
    assert.ok(jpeg && jpeg[0] === 0xff && jpeg[1] === 0xd8);
  });
});

async function finalizeOnly(store: ReturnType<typeof createMemoryStore>, id: string) {
  const { finalizeAlert } = await import("../src/lib/pipeline.ts");
  await finalizeAlert(store, id);
}

function sample(id: string, at: string, aiClass: MonitorEvent["aiClass"], caption: string): MonitorEvent {
  return {
    id,
    deviceId: "front-cam",
    topic: "axis/front-cam/event/aoa",
    receivedAt: at,
    occurredAt: at,
    source: "aoa",
    objectClass: aiClass === "animal" ? "human" : "human",
    aiClass,
    state: "active",
    scenario: "yard",
    kind: "event",
    payload: {},
    caption,
    captionSource: "seed",
    captionStatus: "ready",
    snapshotKey: null,
    snapshotContentType: null,
    alertStatus: "sent",
    alertReason: null,
    dedupeKey: `sample:${id}`,
    createdAt: at,
  };
}

void decideAlert;
