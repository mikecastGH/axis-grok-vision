/**
 * There is no default broker. Set EMQX_API_BASE to your own deployment's REST API base,
 * for example https://YOUR_DEPLOYMENT.ala.<region>.emqxsl.com:8443/api/v5
 */

export const DEFAULT_AI_MODEL = "spacexai/grok-4.20-non-reasoning";
export const DEFAULT_TIMEZONE = "UTC";
export const DEFAULT_DEVICE_ID = "front-cam";

export type AppConfig = {
  deviceId: string;
  timezone: string;
  emqxApiBase: string;
  emqxApiKey: string;
  emqxApiSecret: string;
  retentionDays: number;
  /** Days to keep the one-per-day time-lapse frames (separate from RETENTION_DAYS). */
  timelapseRetentionDays: number;
  alertGraceMs: number;
  snapWaitMs: number;
  aiModel: string;
};

export function readConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const deviceId = env.CAMERA_DEVICE_ID?.trim() || DEFAULT_DEVICE_ID;
  const requestedWait = Number(env.SNAP_WAIT_MS ?? 12_000);
  return {
    deviceId,
    timezone: env.TIMEZONE?.trim() || DEFAULT_TIMEZONE,
    emqxApiBase: (env.EMQX_API_BASE?.trim() || "").replace(/\/$/, ""),
    emqxApiKey: env.EMQX_API_KEY?.trim() ?? "",
    emqxApiSecret: env.EMQX_API_SECRET?.trim() ?? "",
    retentionDays: clampNumber(env.RETENTION_DAYS, 7, 1, 30),
    // Blob TTL allows 1-730 days, so cap the configured value there.
    timelapseRetentionDays: clampNumber(env.TIMELAPSE_RETENTION_DAYS, 180, 1, 730),
    alertGraceMs: clampNumber(env.ALERT_GRACE_MS, 8_000, 0, 20_000),
    snapWaitMs: Math.min(15_000, clampNumber(String(requestedWait), 12_000, 0, 15_000)),
    aiModel: env.AI_MODEL?.trim() || DEFAULT_AI_MODEL,
  };
}

/**
 * On Vercel the AI Gateway is reached with the project's OIDC token. The
 * runtime hands that token to each request, so VERCEL_OIDC_TOKEN is usually
 * not in process.env. Running on Vercel (VERCEL=1) therefore counts as configured.
 * AI_DISABLED=1 is the kill switch and always wins.
 */
export function aiConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.AI_DISABLED === "1") return false;
  return Boolean(env.AI_GATEWAY_API_KEY || env.VERCEL_OIDC_TOKEN || env.VERCEL === "1");
}

export function blobConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.BLOB_READ_WRITE_TOKEN || env.BLOB_STORE_ID);
}

export function isDemoMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DEMO_MODE === "1" || env.DEMO_MODE === "true";
}

function clampNumber(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function snapTopic(deviceId: string): string {
  return `axis/${deviceId}/cmd/snap`;
}
