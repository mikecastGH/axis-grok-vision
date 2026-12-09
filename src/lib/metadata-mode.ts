import { readConfig, type AppConfig } from "@/lib/config";
import type { Store } from "@/lib/types";

/**
 * Metadata-only privacy mode and the activity settings (zones, snapshot rules).
 * Stored in app_kv so the settings table is untouched. Default: privacy mode normal, one "Yard" zone, no rules.
 */
export type PrivacyMode = "normal" | "metadata_only";

export const KV_PRIVACY = "privacy:mode";
export const KV_PRIVACY_PUBLISH = "privacy:mode_publish";
export const KV_ZONES = "activity:zones";
export const KV_RULES = "activity:rules";
export const KV_RULE_SNAP = "activity:rule_snap";
export const KV_REJECTS = "activity:rejects";

export type Zone = { id: string; name: string; polygon: [number, number][] };

/** Default zone: the AOA "Yard" scenario. Until a polygon is drawn, it covers the whole frame. */
export const DEFAULT_ZONES: Zone[] = [
  { id: "yard", name: "Yard", polygon: [[0, 0], [1, 0], [1, 1], [0, 1]] },
];

export type SnapRule = {
  id: string;
  name: string;
  cls: "person" | "vehicle" | "bike" | "any";
  zone: string;
  minDwellS: number;
  when: "any" | "night";
  /** Opt-in: this rule may ask the camera for one snapshot, even in metadata-only mode. */
  allowSnap: boolean;
  enabled: boolean;
};

/**
 * Metadata mode is OFF unless METADATA_MODE is set to on (or 1, true, yes). While it is off the scene ingest
 * route and the activity routes answer 404, the Activity card and the privacy toggle are hidden, and the
 * privacy mode always reads as "normal", so the kit behaves exactly as it did before this feature.
 */
export const METADATA_OFF = { error: "Metadata mode is off. Set METADATA_MODE=on to use it." } as const;

export function metadataEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(on|1|true|yes)$/i.test(env.METADATA_MODE?.trim() ?? "");
}

export async function getPrivacyMode(store: Store): Promise<PrivacyMode> {
  if (!metadataEnabled()) return "normal";
  const value = await store.getKv(KV_PRIVACY).catch(() => null);
  return value === "metadata_only" ? "metadata_only" : "normal";
}

export async function metadataOnly(store: Store): Promise<boolean> {
  return (await getPrivacyMode(store)) === "metadata_only";
}

export function modeTopic(deviceId: string): string {
  return `axis/${deviceId}/cmd/mode`;
}

export type ModePublish = { status: "published" | "no_subscriber" | "failed" | "skipped"; httpStatus: number; detail: string; at: string };

/**
 * Held (retained) MQTT message telling the camera whether image uploads are allowed.
 * The camera image rules can use it as an extra MQTT condition; the server also drops images itself.
 */
export async function publishModeMessage(config: AppConfig, images: "on" | "off", fetchImpl: typeof fetch = fetch): Promise<ModePublish> {
  const at = new Date().toISOString();
  if (!config.emqxApiBase || !config.emqxApiKey || !config.emqxApiSecret) {
    return { status: "skipped", httpStatus: 0, detail: "EMQX_API_BASE, EMQX_API_KEY and EMQX_API_SECRET are not all set.", at };
  }
  const auth = Buffer.from(`${config.emqxApiKey}:${config.emqxApiSecret}`).toString("base64");
  const body = {
    topic: modeTopic(config.deviceId),
    payload: JSON.stringify({ images, at }),
    qos: 1,
    retain: true,
    payload_encoding: "plain",
  };
  try {
    const response = await fetchImpl(`${config.emqxApiBase}/publish`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000),
    });
    const text = await response.text();
    if (response.status === 202 || text.includes("no_matching_subscribers")) {
      return { status: "no_subscriber", httpStatus: response.status, detail: "Held message stored; no camera subscribed to the mode topic yet.", at };
    }
    if (!response.ok) return { status: "failed", httpStatus: response.status, detail: `EMQX returned ${response.status}.`, at };
    return { status: "published", httpStatus: response.status, detail: "Published (held).", at };
  } catch (error) {
    return { status: "failed", httpStatus: 0, detail: error instanceof Error ? error.message.slice(0, 160) : "Broker request failed.", at };
  }
}

export async function setPrivacyMode(store: Store, mode: PrivacyMode, fetchImpl: typeof fetch = fetch): Promise<{ mode: PrivacyMode; publish: ModePublish }> {
  if (!metadataEnabled()) throw new Error("METADATA_MODE is off.");
  await store.setKv(KV_PRIVACY, mode);
  const publish = await publishModeMessage(readConfig(), mode === "metadata_only" ? "off" : "on", fetchImpl);
  await store.setKv(KV_PRIVACY_PUBLISH, JSON.stringify(publish));
  return { mode, publish };
}

export async function lastModePublish(store: Store): Promise<ModePublish | null> {
  const raw = await store.getKv(KV_PRIVACY_PUBLISH).catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ModePublish;
  } catch {
    return null;
  }
}

const ID = /^[a-z0-9_-]{1,32}$/;

export function cleanZones(value: unknown): Zone[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 12) return null;
  const zones: Zone[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const z = item as Record<string, unknown>;
    const id = typeof z.id === "string" ? z.id.trim().toLowerCase() : "";
    const name = typeof z.name === "string" ? z.name.trim().slice(0, 40) : "";
    if (!ID.test(id) || !name || id === "all") return null;
    if (!Array.isArray(z.polygon) || z.polygon.length < 3 || z.polygon.length > 32) return null;
    const polygon: [number, number][] = [];
    for (const point of z.polygon) {
      if (!Array.isArray(point) || point.length !== 2) return null;
      const [x, y] = point.map(Number);
      if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
      polygon.push([x, y]);
    }
    if (zones.some((other) => other.id === id)) return null;
    zones.push({ id, name, polygon });
  }
  return zones;
}

export function cleanRules(value: unknown): SnapRule[] | null {
  if (!Array.isArray(value) || value.length > 10) return null;
  const rules: SnapRule[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim().toLowerCase() : "";
    const name = typeof r.name === "string" ? r.name.trim().slice(0, 60) : "";
    const cls = r.cls === "person" || r.cls === "vehicle" || r.cls === "bike" || r.cls === "any" ? r.cls : null;
    const zone = typeof r.zone === "string" && (r.zone === "any" || ID.test(r.zone)) ? r.zone : null;
    const minDwellS = Number(r.minDwellS ?? 0);
    const when = r.when === "night" ? "night" : r.when === "any" || r.when === undefined ? "any" : null;
    if (!ID.test(id) || !name || !cls || !zone || !when || !(minDwellS >= 0 && minDwellS <= 3600)) return null;
    if (rules.some((other) => other.id === id)) return null;
    rules.push({ id, name, cls, zone, minDwellS: Math.round(minDwellS), when, allowSnap: r.allowSnap === true, enabled: r.enabled !== false });
  }
  return rules;
}

async function readJson<T>(store: Store, key: string): Promise<T | null> {
  const raw = await store.getKv(key).catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function getZones(store: Store): Promise<Zone[]> {
  return cleanZones(await readJson(store, KV_ZONES)) ?? DEFAULT_ZONES;
}

export async function getRules(store: Store): Promise<SnapRule[]> {
  return cleanRules(await readJson(store, KV_RULES)) ?? [];
}

export async function saveZones(store: Store, zones: Zone[]): Promise<void> {
  await store.setKv(KV_ZONES, JSON.stringify(zones));
}

export async function saveRules(store: Store, rules: SnapRule[]): Promise<void> {
  await store.setKv(KV_RULES, JSON.stringify(rules));
}

/** A rule snap that was just requested; in metadata-only mode only this one upload is accepted. */
export type RuleSnap = { snapId: string; ruleId: string; ruleName: string; trackId: string; text: string; until: string };

export async function getRuleSnap(store: Store): Promise<RuleSnap | null> {
  return readJson<RuleSnap>(store, KV_RULE_SNAP);
}

export async function setRuleSnap(store: Store, value: RuleSnap | null): Promise<void> {
  await store.setKv(KV_RULE_SNAP, value ? JSON.stringify(value) : "");
}

/** Count raw (unfiltered) tracks rejected because they carried an image, plate or face field. */
export async function noteRejected(store: Store, reason: string): Promise<void> {
  const current = (await readJson<{ count: number; last: string; reason: string }>(store, KV_REJECTS)) ?? { count: 0, last: "", reason: "" };
  await store.setKv(KV_REJECTS, JSON.stringify({ count: current.count + 1, last: new Date().toISOString(), reason: reason.slice(0, 120) }));
}

/** Reset the reject counter (used by the owner's "clear test data" action). */
export async function clearRejects(store: Store): Promise<void> {
  await store.setKv(KV_REJECTS, "");
}

export async function getRejects(store: Store): Promise<{ count: number; last: string; reason: string } | null> {
  return readJson(store, KV_REJECTS);
}
