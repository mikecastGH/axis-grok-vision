import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { blobConfigured, readConfig } from "@/lib/config";

const SAFE_KEY = /^[a-z0-9][a-z0-9/_.-]{0,180}$/i;

export function assertSafeKey(key: string): void {
  if (!SAFE_KEY.test(key) || key.includes("..") || key.includes("//")) {
    throw new Error("Invalid snapshot key");
  }
}

export function imageUrlFor(key: string | null): string | null {
  if (!key) return null;
  if (key.startsWith("demo/")) return `/${key}`;
  return `/api/media?key=${encodeURIComponent(key)}`;
}

export const TIMELAPSE_PREFIX = "timelapse/";
/** Every stored image expires from Blob after this many days, unless it is a time-lapse frame. */
export const DEFAULT_BLOB_TTL_DAYS = 7;
/** Largest TTL Blob accepts. */
export const MAX_BLOB_TTL_DAYS = 730;

export function isTimelapseKey(key: string | null | undefined): boolean {
  return Boolean(key && key.startsWith(TIMELAPSE_PREFIX));
}

/**
 * Blob expiry for a key: time-lapse frames (timelapse/ prefix) use the configured
 * time-lapse retention; every other image keeps the 7-day expiry.
 */
export function blobTtlDaysFor(key: string, env: NodeJS.ProcessEnv = process.env): number {
  if (!isTimelapseKey(key)) return DEFAULT_BLOB_TTL_DAYS;
  return Math.max(DEFAULT_BLOB_TTL_DAYS, Math.min(MAX_BLOB_TTL_DAYS, readConfig(env).timelapseRetentionDays));
}

export async function putMedia(key: string, bytes: Buffer, contentType: string): Promise<void> {
  assertSafeKey(key);
  if (blobConfigured()) {
    const { put } = await import("@vercel/blob");
    await put(key, bytes, {
      access: "private",
      contentType,
      addRandomSuffix: false,
      allowOverwrite: true,
      ttlDays: blobTtlDaysFor(key),
    });
    return;
  }
  const path = localPath(key);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(/* turbopackIgnore: true */ path, bytes);
}

export async function getMedia(key: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  assertSafeKey(key);
  if (key.startsWith("demo/")) {
    const file = key.slice("demo/".length);
    if (!/^[a-z0-9.-]+$/i.test(file)) return null;
    try {
      const bytes = readFileSync(join(process.cwd(), "public", "demo", file));
      const contentType = file.endsWith(".svg") ? "image/svg+xml" : "image/jpeg";
      return { bytes, contentType };
    } catch {
      return null;
    }
  }
  if (blobConfigured()) {
    const { get } = await import("@vercel/blob");
    const result = await get(key, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    const bytes = await streamToBuffer(result.stream);
    return { bytes, contentType: result.blob.contentType || "image/jpeg" };
  }
  try {
    const bytes = readFileSync(/* turbopackIgnore: true */ localPath(key));
    return { bytes, contentType: key.endsWith(".svg") ? "image/svg+xml" : "image/jpeg" };
  } catch {
    return null;
  }
}

/**
 * Delete a stored image. When called by an event-driven cleanup (options.caller !== "timelapse"),
 * time-lapse frames are never deleted, so no 7-day event cleanup can remove them early.
 */
export async function deleteMedia(key: string | null, options: { caller?: "timelapse" } = {}): Promise<void> {
  if (!key || key.startsWith("demo/")) return;
  if (isTimelapseKey(key) && options.caller !== "timelapse") return;
  try {
    assertSafeKey(key);
  } catch {
    return;
  }
  if (blobConfigured()) {
    const { del } = await import("@vercel/blob");
    await del(key);
    return;
  }
  rmSync(localPath(key), { force: true });
}

function localPath(key: string): string {
  const root = process.env.MEDIA_DIR || join(process.cwd(), "data", "blobs");
  return join(/* turbopackIgnore: true */ root, key);
}

async function streamToBuffer(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  return Buffer.concat(chunks);
}
