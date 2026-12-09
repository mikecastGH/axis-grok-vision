import { createHash } from "node:crypto";
import { stripPrivate } from "@/lib/privacy";

export type ParsedMqtt = {
  topic: string;
  deviceId: string;
  source: string;
  objectClass: string | null;
  state: string | null;
  scenario: string | null;
  occurredAt: string;
  payload: Record<string, unknown>;
  dedupeKey: string;
};

const CLASS_ALIASES: Record<string, string> = {
  human: "human",
  person: "human",
  pedestrian: "human",
  car: "car",
  bus: "bus",
  truck: "truck",
  bike: "bike",
  bicycle: "bike",
  vehicle: "vehicle",
  other: "vehicle",
  glass_break: "glass_break",
  "glass break": "glass_break",
  glassbreak: "glass_break",
  "glass-break": "glass_break",
  scream: "scream",
  shout: "shout",
  speech: "speech",
  cough: "cough",
  "coughing fit": "cough",
  "human presence": "human_presence",
  tamper: "tamper",
  tampering: "tamper",
  casing_open: "casing_open",
  "casing open": "casing_open",
  blocked: "blocked",
  redirected: "redirected",
  blur: "blur",
  blurred: "blur",
  underexposed: "underexposed",
  level: "level",
  adaptive: "level",
};

export function normalizeClass(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  const compact = key.replace(/ /g, "_");
  return CLASS_ALIASES[key] ?? CLASS_ALIASES[compact] ?? (key ? compact : null);
}

export function isInactive(state: string | null): boolean {
  if (!state) return false;
  const value = state.toLowerCase();
  return value === "inactive" || value === "0" || value === "false" || value === "off";
}

export function deviceFromTopic(topic: string, fallback: string): string {
  const parts = topic.split("/").filter(Boolean);
  if (parts[0] === "axis" && parts[1]) return parts[1];
  return fallback;
}

export function sourceFromTopic(topic: string): string | null {
  if (topic.includes("/event/aoa") || topic.endsWith("/aoa")) return "aoa";
  if (topic.includes("/event/audio") || topic.endsWith("/audio")) return "audio";
  if (topic.includes("/tamper")) return "tamper";
  if (topic.includes("/health")) return "health";
  return null;
}

export function sourceForClass(objectClass: string | null, hinted: string | null): string {
  if (hinted && hinted !== "unknown" && hinted !== "snapshot") return hinted;
  if (!objectClass) return hinted || "unknown";
  if (["human", "car", "bus", "truck", "bike", "vehicle"].includes(objectClass)) return "aoa";
  if (["glass_break", "scream", "shout", "speech", "cough", "human_presence", "level"].includes(objectClass)) {
    return "audio";
  }
  if (["blocked", "redirected", "blur", "underexposed"].includes(objectClass)) return "health";
  if (["tamper", "casing_open"].includes(objectClass)) return "tamper";
  return hinted || "unknown";
}

export function parseMqttBody(raw: unknown, input: { fallbackDeviceId: string; receivedAt: Date }): ParsedMqtt {
  const body = asRecord(raw);
  const nested = parseMaybeJson(body.payload);
  const flat = { ...nested, ...withoutPayload(body) };
  const topic = stringField(body.topic) || stringField(flat.topic) || `axis/${input.fallbackDeviceId}/event/unknown`;
  const hintedSource = stringField(flat.source) || sourceFromTopic(topic);
  const objectClass = normalizeClass(flat.class ?? flat.objectClass ?? flat.classification);
  const source = sourceForClass(objectClass, hintedSource);
  const state = stringField(flat.state);
  const scenario = stringField(flat.scenario);
  const occurredAt = parseTime(body.publish_received_at ?? flat.publish_received_at ?? body.timestamp, input.receivedAt);
  const payload = stripPrivate(flat);
  const dedupeKey = createHash("sha256")
    .update([topic, occurredAt, source, objectClass ?? "", state ?? "", scenario ?? ""].join("|"))
    .digest("hex");
  return {
    topic,
    deviceId: stringField(flat.device) || deviceFromTopic(topic, input.fallbackDeviceId),
    source,
    objectClass,
    state,
    scenario,
    occurredAt,
    payload,
    dedupeKey,
  };
}

export function extractJpeg(buffer: Buffer): Buffer | null {
  const start = buffer.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
  if (start < 0) return null;
  const end = buffer.lastIndexOf(Buffer.from([0xff, 0xd9]));
  if (end > start) return buffer.subarray(start, end + 2);
  return buffer.subarray(start);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function withoutPayload(body: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...body };
  delete rest.payload;
  return rest;
}

function parseMaybeJson(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string") return {};
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return {};
  }
}

function stringField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "undefined" || trimmed === "null") return null;
  return trimmed;
}

export const REPLAY_WINDOW_MS = 5 * 60 * 1000;
export const FUTURE_SKEW_MS = 60 * 1000;

/** Reject events older than 5 minutes, or more than a minute ahead of this server. */
export function eventTimeAccepted(occurredAt: string, now = Date.now()): boolean {
  const time = Date.parse(occurredAt);
  if (!Number.isFinite(time)) return false;
  if (time > now + FUTURE_SKEW_MS) return false;
  if (now - time > REPLAY_WINDOW_MS) return false;
  return true;
}

function parseTime(value: unknown, fallback: Date): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 1e9) {
      const ms = numeric < 1e12 ? numeric * 1000 : numeric;
      return new Date(ms).toISOString();
    }
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return fallback.toISOString();
}
