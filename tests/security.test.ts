import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LOGIN_LOCK_AFTER, loginLocked, nextLoginFailure, secretMatches } from "../src/lib/auth.ts";
import { assistantRouteAllowed } from "../src/lib/guard.ts";
import { mediaHeaders, NO_STORE, SECURITY_HEADERS } from "../src/lib/http.ts";
import { eventTimeAccepted } from "../src/lib/parse.ts";
import { createMemoryStore } from "../src/lib/store-memory.ts";

describe("security", () => {
  it("does not accept a secret in the query string", () => {
    const request = new Request("https://camera.example.com/api/ingest/mqtt?secret=s3cret", {
      headers: { authorization: "Basic " + Buffer.from("ingest:other").toString("base64") },
    });
    assert.equal(secretMatches(request, "s3cret"), false);
    const header = new Request("https://camera.example.com/api/ingest/mqtt", { headers: { "x-ingest-secret": "s3cret" } });
    assert.equal(secretMatches(header, "s3cret"), true);
    const basic = new Request("https://camera.example.com/api/ingest/snapshot", {
      headers: { authorization: "Basic " + Buffer.from("ingest:snap-secret").toString("base64") },
    });
    assert.equal(secretMatches(basic, "snap-secret"), true);
    assert.equal(secretMatches(basic, "mqtt-secret"), false);
  });

  it("scopes the assistant token to read and a few posts", () => {
    const allow = [
      ["GET", "/api/events"],
      ["GET", "/api/stories"],
      ["GET", "/api/media"],
      ["POST", "/api/snap"],
      ["POST", "/api/chat"],
    ] as const;
    for (const [method, path] of allow) {
      assert.equal(assistantRouteAllowed(new Request(`https://camera.example.com${path}`, { method })), true);
    }
    assert.equal(assistantRouteAllowed(new Request("https://camera.example.com/api/settings", { method: "GET" })), false);
    assert.equal(assistantRouteAllowed(new Request("https://camera.example.com/api/settings", { method: "PATCH" })), false);
    assert.equal(assistantRouteAllowed(new Request("https://camera.example.com/api/snap", { method: "GET" })), false);
    assert.equal(assistantRouteAllowed(new Request("https://camera.example.com/api/events/purge-test", { method: "POST" })), false);
  });

  it("rejects mqtt times outside a 5 minute window", () => {
    const now = Date.parse("2026-12-07T15:00:00.000Z");
    assert.equal(eventTimeAccepted(new Date(now - 60_000).toISOString(), now), true);
    assert.equal(eventTimeAccepted(new Date(now + 30_000).toISOString(), now), true);
    assert.equal(eventTimeAccepted(new Date(now - 6 * 60_000).toISOString(), now), false);
    assert.equal(eventTimeAccepted(new Date(now + 2 * 60_000).toISOString(), now), false);
  });

  it("marks media and pages as uncached and framed off", () => {
    const headers = mediaHeaders("image/jpeg");
    assert.equal(headers.get("cache-control"), NO_STORE);
    assert.equal(headers.get("content-disposition"), 'inline; filename="frame"');
    assert.equal(headers.get("cross-origin-resource-policy"), "same-origin");
    const csp = SECURITY_HEADERS.find((item) => item.key === "Content-Security-Policy")?.value ?? "";
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self' 'unsafe-inline'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(SECURITY_HEADERS.find((item) => item.key === "X-Frame-Options")?.value, "DENY");
  });

  it("locks sign-in for 15 minutes after 8 failures and deletes test events", async () => {
    let failures = 0;
    let locked: string | null = null;
    for (let i = 0; i < LOGIN_LOCK_AFTER; i += 1) {
      const next = nextLoginFailure(failures);
      failures = next.failures;
      locked = next.lockedUntil;
    }
    assert.equal(loginLocked(failures, locked, Date.now()), true);
    const store = createMemoryStore();
    await store.insertEvent({
      id: "2b6b69bf-a3a2-402b-a57c-0d2580ff5193",
      deviceId: "front-cam",
      topic: "axis/front-cam/event/aoa",
      receivedAt: new Date().toISOString(),
      occurredAt: new Date().toISOString(),
      source: "aoa",
      objectClass: "human",
      aiClass: "person",
      state: "active",
      scenario: "test",
      kind: "event",
      payload: {},
      caption: null,
      captionSource: null,
      captionStatus: null,
      snapshotKey: null,
      snapshotContentType: null,
      alertStatus: "none",
      alertReason: null,
      dedupeKey: "test-event",
      createdAt: new Date().toISOString(),
    });
    const removed = await store.deleteByScenario("test");
    assert.equal(removed.length, 1);
    assert.equal(await store.getEvent("2b6b69bf-a3a2-402b-a57c-0d2580ff5193"), null);
  });
});
